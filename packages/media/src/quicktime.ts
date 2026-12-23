import { formatOffset, offsetMinutes, validGps, wallClock } from "./exif.js";
import { boxes, child, content, descend, type Box } from "./isobmff.js";
import { ascii, cString, utf8, view, type ByteSource } from "./source.js";
import type { Gps, MediaMetadata } from "./types.js";

// MP4 and QuickTime: the `moov` box, wherever in the file it is. Phones and
// cameras add who, when and where in three places: Apple's `keys`, the older
// `©…` user data, and 3GPP's `loci`.

/** Seconds from 1904, QuickTime's epoch, to 1970. */
const EPOCH_1904 = 2_082_844_800;

/** "+27.5916+086.5640+8850/" (ISO 6709), degrees with decimals. */
export function iso6709(s: string | undefined): Gps | undefined {
  const m = s ? /^([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/.exec(s) : null;
  return m ? validGps(Number(m[1]), Number(m[2]), m[3] === undefined ? undefined : Number(m[3])) : undefined;
}

/** "2023-05-01T10:00:00+0530" → the wall clock and its offset. */
function zoned(s: string | undefined): { local: string; offset?: string } | null {
  const local = wallClock(s);
  if (!local) return null;
  const m = /(?:(Z)|([+-]\d{2}):?(\d{2}))$/.exec(s!);
  const offset = m ? (m[1] ? "+00:00" : `${m[2]}:${m[3]}`) : undefined;
  return offset && offsetMinutes(offset) !== null ? { local, offset } : { local };
}

interface Header {
  createdAt: number | null;
  seconds: number | null;
}

/** `mvhd` and `mdhd` start the same way. */
function header(b: Uint8Array | null): Header {
  if (!b || b.length < 20) return { createdAt: null, seconds: null };
  const v = view(b);
  const long = b[0] === 1;
  if (long && b.length < 32) return { createdAt: null, seconds: null };
  const u64 = (o: number) => v.getUint32(o) * 2 ** 32 + v.getUint32(o + 4);
  const created = long ? u64(4) : v.getUint32(4);
  const scale = v.getUint32(long ? 20 : 12);
  const duration = long ? u64(24) : v.getUint32(16);
  const at = (created - EPOCH_1904) * 1000;
  return {
    // A camera with no clock writes 0, or 1970.
    createdAt: at > Date.UTC(1990, 0) && at < Date.now() + 86_400_000 * 2 ? at : null,
    seconds: scale > 0 && duration < (long ? 2 ** 63 : 0xffffffff) ? duration / scale : null,
  };
}

async function sampleEntry(src: ByteSource, stbl: Box | null): Promise<string | undefined> {
  const stsd = await child(src, stbl, "stsd");
  const b = stsd ? await src.read(stsd.at + 12, 4) : null;
  return b?.length === 4 ? ascii(b).trim() || undefined : undefined;
}

async function sampleCount(src: ByteSource, stbl: Box | null): Promise<number> {
  const b = await content(src, await child(src, stbl, "stts"));
  if (!b || b.length < 8) return 0;
  const v = view(b);
  let n = 0;
  for (let i = 0, at = 8; i < v.getUint32(4) && at + 8 <= b.length; i++, at += 8) n += v.getUint32(at);
  return n;
}

async function readTrack(out: MediaMetadata, src: ByteSource, trak: Box): Promise<void> {
  const mdia = await child(src, trak, "mdia");
  const hdlr = await child(src, mdia, "hdlr");
  const kind = hdlr ? ascii(await src.read(hdlr.at + 8, 4)) : "";
  const stbl = await descend(src, mdia, "minf", "stbl");
  if (kind === "soun" && !out.audioCodec) {
    const codec = await sampleEntry(src, stbl);
    if (codec) out.audioCodec = codec;
  }
  if (kind !== "vide" || out.videoCodec) return;
  const codec = await sampleEntry(src, stbl);
  if (codec) out.videoCodec = codec;
  const tkhd = await content(src, await child(src, trak, "tkhd"), 256);
  if (tkhd && tkhd.length >= 84) {
    const v = view(tkhd);
    const m = tkhd[0] === 1 ? 52 : 40; // the matrix; width and height follow it
    const [w, h] = [v.getUint32(m + 36) / 65536, v.getUint32(m + 40) / 65536];
    const [a, b] = [v.getInt32(m), v.getInt32(m + 4)];
    const turned = Math.abs(b) > Math.abs(a);
    if (w >= 1 && h >= 1) {
      out.width = Math.round(turned ? h : w);
      out.height = Math.round(turned ? w : h);
    }
  }
  const { seconds } = header(await content(src, await child(src, mdia, "mdhd"), 256));
  const frames = await sampleCount(src, stbl);
  if (seconds && frames > 1) out.fps = Math.round((frames / seconds) * 100) / 100;
}

/** Apple's `meta`: names in `keys`, values in `ilst` by the name's number. */
async function readKeys(src: ByteSource, meta: Box | null): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!meta) return out;
  // QuickTime writes a plain box here, MP4 one with a version in front.
  const skip = ascii(await src.read(meta.at + 4, 4)) === "hdlr" ? 0 : 4;
  const keys = await content(src, await child(src, meta, "keys", skip), 256 * 1024);
  const ilst = await child(src, meta, "ilst", skip);
  if (!ilst) return out;
  const names: string[] = [];
  if (keys && keys.length >= 8) {
    const v = view(keys);
    for (let i = 0, at = 8; i < v.getUint32(4) && at + 8 <= keys.length; i++) {
      const size = v.getUint32(at);
      if (size < 8) break;
      names.push(utf8(keys.subarray(at + 8, at + size)));
      at += size;
    }
  }
  for await (const item of boxes(src, ilst.at, ilst.end)) {
    const b = item.type; // four characters, or the name's number
    const n = (b.charCodeAt(0) << 24) | (b.charCodeAt(1) << 16) | (b.charCodeAt(2) << 8) | b.charCodeAt(3);
    const name = names[n - 1] ?? b;
    const data = await content(src, await child(src, item, "data"), 64 * 1024);
    if (data && data.length > 8 && view(data).getUint32(0) === 1) out.set(name, utf8(data.subarray(8)).trim());
  }
  return out;
}

/** The `©…` strings: a length and a language, then text. */
async function readUserData(src: ByteSource, udta: Box | null): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!udta) return out;
  for await (const b of boxes(src, udta.at, udta.end)) {
    if (b.type.charCodeAt(0) === 0xa9) {
      const c = await content(src, b, 64 * 1024);
      if (c && c.length > 4) out.set(b.type.slice(1), cString(c.subarray(4, 4 + view(c).getUint16(0))));
    } else if (b.type === "loci") {
      const c = await content(src, b, 4096);
      const name = c ? c.indexOf(0, 6) : -1;
      if (c && name > 0 && name + 14 <= c.length) {
        const v = view(c);
        const fixed = (o: number) => v.getInt32(o) / 65536;
        out.set("loci", [name + 6, name + 2].map((o) => `${fixed(o) < 0 ? "" : "+"}${fixed(o).toFixed(5)}`).join(""));
      }
    }
  }
  return out;
}

/** A fragmented file's index: how long each part is. */
async function indexedSeconds(src: ByteSource): Promise<number> {
  const b = await content(src, await child(src, { at: 0, end: src.size }, "sidx"), 1024 * 1024);
  if (!b || b.length < 32) return 0;
  const v = view(b);
  let at = b[0] === 1 ? 30 : 22;
  let n = 0;
  for (let left = v.getUint16(at); left > 0 && at + 14 <= b.length; left--, at += 12) n += v.getUint32(at + 6);
  return n / (v.getUint32(8) || 1);
}

export async function readMovie(out: MediaMetadata, src: ByteSource): Promise<void> {
  const moov = await child(src, { at: 0, end: src.size }, "moov");
  if (!moov) return;
  const mvhd = header(await content(src, await child(src, moov, "mvhd"), 256));
  let seconds = mvhd.seconds;
  if (!seconds) {
    // A fragmented file says how long it is somewhere else.
    const mehd = await content(src, await descend(src, moov, "mvex", "mehd"), 64);
    const scale = await content(src, await child(src, moov, "mvhd"), 256);
    if (mehd && scale && mehd.length >= 8) {
      const v = view(mehd);
      const n = mehd[0] === 1 && mehd.length >= 12 ? v.getUint32(4) * 2 ** 32 + v.getUint32(8) : v.getUint32(4);
      seconds = n / (view(scale).getUint32(scale[0] === 1 ? 20 : 12) || 1);
    }
  }
  seconds ||= await indexedSeconds(src);
  if (seconds) out.durationMs = Math.round(seconds * 1000);
  for await (const b of boxes(src, moov.at, moov.end)) if (b.type === "trak") await readTrack(out, src, b);

  const udta = await child(src, moov, "udta");
  const keys = new Map([...(await readKeys(src, await child(src, udta, "meta"))), ...(await readKeys(src, await child(src, moov, "meta")))]);
  const user = await readUserData(src, udta);
  const text = (k: keyof MediaMetadata & ("make" | "model" | "software" | "title" | "description" | "contentId"), ...from: (string | undefined)[]) => {
    const v = from.find(Boolean);
    if (v) out[k] = v.slice(0, 5000);
  };
  const apple = (k: string) => keys.get(`com.apple.quicktime.${k}`);
  text("make", apple("make"), keys.get("com.android.manufacturer"), user.get("mak"));
  text("model", apple("model"), keys.get("com.android.model"), user.get("mod"));
  text("software", apple("software"), user.get("swr"));
  text("title", apple("title"), keys.get("\u00a9nam"));
  text("description", apple("description"), keys.get("\u00a9cmt"));
  text("contentId", apple("content.identifier"));
  const gps = iso6709(apple("location.ISO6709")) ?? iso6709(user.get("xyz")) ?? iso6709(user.get("loci"));
  if (gps) out.gps = gps;

  const when = zoned(apple("creationdate")) ?? zoned(user.get("day"));
  if (when?.offset) {
    out.dateTimeOriginal = when.local;
    out.offsetTimeOriginal = when.offset;
  } else if (mvhd.createdAt !== null) {
    // The header's clock is UTC. A wall clock without a zone, next to it, gives the zone.
    const diff = when ? Math.round((Date.parse(`${when.local}Z`) - mvhd.createdAt) / 900_000) * 15 : 0;
    const offset = when && Math.abs(diff) <= 14 * 60 ? diff : 0;
    out.dateTimeOriginal = new Date(mvhd.createdAt + offset * 60_000).toISOString().slice(0, 19);
    out.offsetTimeOriginal = formatOffset(offset);
  } else if (when) out.dateTimeOriginal = when.local;
}
