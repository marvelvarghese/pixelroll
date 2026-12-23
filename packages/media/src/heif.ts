import { readExifBlock } from "./exif.js";
import { child, content, type Box } from "./isobmff.js";
import { findMotion } from "./jpeg.js";
import { ascii, bytesSource, utf8, view, type ByteSource } from "./source.js";
import type { MediaMetadata } from "./types.js";
import { applyXmp, Xmp } from "./xmp.js";

// HEIC, HEIF and AVIF: a `meta` box lists the file's items (the picture, its
// tiles, EXIF, XMP), where each is, and each one's size and rotation.

interface Item {
  id: number;
  type: string;
  contentType: string;
}

function readItems(b: Uint8Array): Item[] {
  const v = view(b);
  const long = b[0]! > 0;
  const count = long ? v.getUint32(4) : v.getUint16(4);
  const out: Item[] = [];
  let at = long ? 8 : 6;
  for (let i = 0; i < count && at + 20 <= b.length; i++) {
    const size = v.getUint32(at);
    const version = b[at + 8]!;
    if (size < 20 || at + size > b.length) break;
    if (version >= 2) {
      const wide = version === 3 ? 4 : 2;
      const id = wide === 4 ? v.getUint32(at + 12) : v.getUint16(at + 12);
      const t = at + 12 + wide + 2;
      const type = ascii(b, t, t + 4);
      // item_name\0content_type\0
      const names = ascii(b, t + 4, at + size).split("\0");
      out.push({ id, type, contentType: type === "mime" ? (names[1] ?? "") : "" });
    }
    at += size;
  }
  return out;
}

interface Location {
  inIdat: boolean;
  extents: { offset: number; length: number }[];
}

function readLocations(b: Uint8Array, want: Set<number>): Map<number, Location> {
  const v = view(b);
  const version = b[0]!;
  const [offsetSize, lengthSize] = [b[4]! >> 4, b[4]! & 15];
  const [baseSize, indexSize] = [b[5]! >> 4, version > 0 ? b[5]! & 15 : 0];
  const out = new Map<number, Location>();
  let at = 6;
  const uint = (n: number) => {
    const r = n === 8 ? v.getUint32(at) * 2 ** 32 + v.getUint32(at + 4) : n === 4 ? v.getUint32(at) : n === 2 ? v.getUint16(at) : 0;
    at += n;
    return r;
  };
  const count = uint(version < 2 ? 2 : 4);
  for (let i = 0; i < count; i++) {
    const id = uint(version < 2 ? 2 : 4);
    const method = version > 0 ? uint(2) & 15 : 0;
    at += 2; // data reference
    const base = uint(baseSize);
    const extents = [];
    for (let n = uint(2); n > 0; n--) {
      at += indexSize;
      const offset = base + uint(offsetSize);
      extents.push({ offset, length: uint(lengthSize) });
    }
    if (want.has(id) && method < 2) out.set(id, { inIdat: method === 1, extents });
  }
  return out;
}

/** The displayed size of an item: its `ispe`, turned by its `irot`. */
async function displayedSize(src: ByteSource, iprp: Box | null, id: number): Promise<{ width: number; height: number } | null> {
  const ipco = await content(src, await child(src, iprp, "ipco"), 1024 * 1024);
  const ipma = await content(src, await child(src, iprp, "ipma"), 1024 * 1024);
  if (!ipco || !ipma) return null;
  const props: { type: string; data: Uint8Array }[] = [];
  for (let at = 0; at + 8 <= ipco.length; ) {
    const size = view(ipco).getUint32(at);
    if (size < 8) break;
    props.push({ type: ascii(ipco, at + 4, at + 8), data: ipco.subarray(at + 8, at + size) });
    at += size;
  }
  const v = view(ipma);
  const wideId = ipma[0]! > 0;
  const wideIndex = (ipma[3]! & 1) === 1;
  let at = 8;
  for (let n = v.getUint32(4); n > 0 && at < ipma.length; n--) {
    const item = wideId ? v.getUint32(at) : v.getUint16(at);
    at += wideId ? 4 : 2;
    const mine: typeof props = [];
    for (let k = ipma[at++]!; k > 0; k--) {
      const p = props[(wideIndex ? v.getUint16(at) & 0x7fff : ipma[at]! & 0x7f) - 1];
      at += wideIndex ? 2 : 1;
      if (p) mine.push(p);
    }
    if (item !== id) continue;
    const ispe = mine.find((p) => p.type === "ispe" && p.data.length >= 12);
    if (!ispe) return null;
    const [w, h] = [view(ispe.data).getUint32(4), view(ispe.data).getUint32(8)];
    const turns = (mine.find((p) => p.type === "irot")?.data[0] ?? 0) & 3;
    return turns % 2 ? { width: h, height: w } : { width: w, height: h };
  }
  return null;
}

export async function readHeif(out: MediaMetadata, src: ByteSource): Promise<void> {
  const root = { at: 0, end: src.size };
  const meta = await child(src, root, "meta");
  if (!meta) return;
  const inner = async (type: string) => child(src, meta, type, 4); // a full box: version and flags first
  const iinf = await content(src, await inner("iinf"));
  const iloc = await content(src, await inner("iloc"));
  const pitm = await content(src, await inner("pitm"), 64);
  if (pitm && pitm.length >= 6) {
    const size = await displayedSize(src, await inner("iprp"), pitm[0]! > 0 ? view(pitm).getUint32(4) : view(pitm).getUint16(4));
    if (size) Object.assign(out, size);
  }
  let xmp: Xmp | null = null;
  if (iinf && iloc) {
    const items = readItems(iinf);
    const exif = items.find((i) => i.type === "Exif");
    const rdf = items.find((i) => i.contentType === "application/rdf+xml");
    const where = readLocations(iloc, new Set([exif?.id, rdf?.id].filter((x) => x !== undefined)));
    const idat = await inner("idat");
    const read = async (item: Item | undefined): Promise<Uint8Array | null> => {
      const l = item && where.get(item.id);
      const total = l?.extents.reduce((n, e) => n + e.length, 0) ?? 0;
      if (!l || total === 0 || total > 2 * 1024 * 1024) return null;
      const all = new Uint8Array(total);
      let at = 0;
      for (const e of l.extents) {
        const part = await src.read((l.inIdat ? (idat?.at ?? 0) : 0) + e.offset, e.length);
        all.set(part, at);
        at += part.length;
      }
      return all;
    };
    const block = await read(exif);
    // Four bytes say where in the item the TIFF header is.
    if (block && block.length > 12) await readExifBlock(out, bytesSource(block), 4 + view(block).getUint32(0));
    const packet = await read(rdf);
    if (packet) xmp = new Xmp(utf8(packet));
  }
  // The picture's own rotation counts; EXIF repeats it, and applying both would turn it twice.
  delete out.orientation;
  if (xmp) applyXmp(out, xmp);
  const mpvd = await child(src, root, "mpvd");
  const motion = mpvd && ascii(await src.read(mpvd.at + 4, 4)) === "ftyp" ? { offset: mpvd.at, length: mpvd.end - mpvd.at } : await findMotion(src, xmp);
  if (motion) out.motion = motion;
}
