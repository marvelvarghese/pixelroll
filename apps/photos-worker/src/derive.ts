import { bytesSource, readMetadata, tiffOf, type EmbeddedJpeg, type MediaMetadata } from "@saas/media";
import type { Env } from "./env.js";
import type { Original } from "./original.js";

// What is made from an original (photos-api design §4): a thumbnail and a
// preview of everything, through the Images binding, and for a video a
// browser may not play, a preview it can, through Media Transformations.
//
// Both services refuse some files for good (too large, not a picture they
// know). Such a file gets an icon and a reason. Any other failure is thrown,
// so the Workflow tries again.

export const STILLS = [
  { kind: "thumb", size: 250, quality: 75 },
  { kind: "preview", size: 1440, quality: 82 },
] as const;

/** Largest input the Images binding takes. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Media Transformations: under 100 MB in, up to 10 minutes in, up to a minute out. */
const MAX_VIDEO_BYTES = 100_000_000;
const MAX_VIDEO_MS = 10 * 60_000;
const MAX_CLIP_MS = 60_000;
const CLIP_EDGE = 1280;

export interface MadeFile {
  kind: "thumb" | "preview" | "video_preview";
  mime: string;
  width: number;
  height: number;
  bytes: Uint8Array;
}

/** An icon's reason. `refused_<code>` is the service's own code. */
export type NoStill = "too_large" | "too_long" | "no_preview" | "unavailable" | `refused_${number}`;
export type Stills = { still: "ready"; files: MadeFile[]; width: number; height: number } | { still: "icon"; reason: NoStill; files: [] };

/** Too large (bytes or pixels), not a picture or video, or a format it cannot open: asking again changes nothing. */
const REFUSED = new Set([9402, 9412, 9413, 9520]);
/**
 * Media Transformations puts its number in the text and gives no `code`. Only
 * this one is read there, with its words, as stage gave it for a fragmented
 * MP4: anything else may be an outage, which is tried again.
 */
const NOT_MEDIA = /^(?:Error: )?MEDIA_TRANSFORMATION_ERROR 9412: .*\bInvalid input media\b/;
function refusal(err: unknown): NoStill | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === undefined && err instanceof Error && NOT_MEDIA.test(err.message)) return "refused_9412";
  return typeof code === "number" && REFUSED.has(code) ? `refused_${code}` : null;
}

/**
 * What a made file must not say, since it is shown to people who are not told
 * where and when a photo was taken. A WebP keeps such words in chunks of their
 * own, which are taken out here whatever Images left in.
 */
export function bareWebp(b: Uint8Array): Uint8Array {
  const word = (at: number) => String.fromCharCode(...b.subarray(at, at + 4));
  if (b.length < 20 || word(0) !== "RIFF" || word(8) !== "WEBP") return b;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Uint8Array(b.length);
  out.set(b.subarray(0, 12));
  let to = 12;
  for (let at = 12; at + 8 <= b.length; ) {
    const size = Math.min(8 + v.getUint32(at + 4, true) + (v.getUint32(at + 4, true) & 1), b.length - at);
    if (!/^(EXIF|XMP )$/.test(word(at))) {
      out.set(b.subarray(at, at + size), to);
      // The first chunk of an extended file says which others follow.
      if (word(at) === "VP8X") out[to + 8] = out[to + 8]! & ~0x0c;
      to += size;
    }
    at += size;
  }
  new DataView(out.buffer).setUint32(4, to - 8, true);
  return out.slice(0, to);
}

/** Whether a made video says where, when or with what it was taken. */
async function tells(b: Uint8Array, original: MediaMetadata | null): Promise<boolean> {
  const m = await readMetadata(bytesSource(b), "video/mp4");
  return Boolean(m && (m.gps || m.make || m.model || m.title || m.description || m.contentId || (m.takenAt !== undefined && m.takenAt === original?.takenAt)));
}

const streamOf = (b: Uint8Array): ReadableStream<Uint8Array> => new Blob([new Uint8Array(b)]).stream();

type Turn = Pick<ImageTransform, "rotate" | "flip">;
/** EXIF orientation as a turn: for a RAW's preview that does not carry its own. */
const TURN: Record<number, Turn> = { 2: { flip: "h" }, 3: { rotate: 180 }, 4: { flip: "v" }, 6: { rotate: 90 }, 8: { rotate: 270 } };

/** The smallest embedded picture that fills a preview, or the largest there is. */
export function bestPreview(list: EmbeddedJpeg[] | undefined): EmbeddedJpeg | null {
  const edge = (p: EmbeddedJpeg) => Math.max(p.width, p.height);
  const usable = (list ?? []).filter((p) => p.length <= MAX_IMAGE_BYTES).sort((a, b) => edge(a) - edge(b));
  return usable.find((p) => edge(p) >= STILLS[1].size) ?? usable.at(-1) ?? null;
}

/** A picture Images can open, and how to turn it. */
async function picture(o: Original, meta: MediaMetadata | null): Promise<{ bytes: Uint8Array; turn?: Turn } | NoStill> {
  if (meta?.kind !== "raw") {
    // A motion photo's video comes after the picture and is not needed.
    const length = meta?.motion ? meta.motion.offset : o.size;
    if (length <= MAX_IMAGE_BYTES) {
      const bytes = await o.bytes(0, length);
      // In a HEIC the video is in a box of its own: without its 8-byte head too,
      // which would promise more than is there, and Images refuses such a file.
      const boxed = meta?.motion && String.fromCharCode(...bytes.subarray(-4)) === "mpvd";
      return { bytes: boxed ? bytes.subarray(0, -8) : bytes };
    }
  }
  const p = bestPreview(meta?.previews);
  if (p) {
    const turn = p.orientation === null ? TURN[meta?.orientation ?? 1] : undefined;
    return { bytes: await o.bytes(p.offset, p.length), ...(turn ? { turn } : {}) };
  }
  if (meta?.bitmap) {
    const { width, height, strips } = meta.bitmap;
    const rgb = new Uint8Array(width * height * 3);
    let at = 0;
    for (const s of strips) {
      rgb.set(await o.bytes(s.offset, s.length), at);
      at += s.length;
    }
    const turn = TURN[meta.orientation ?? 1];
    return { bytes: tiffOf(width, height, rgb), ...(turn ? { turn } : {}) };
  }
  return meta?.kind === "raw" ? "no_preview" : "too_large";
}

async function frame(env: Env, o: Original, meta: MediaMetadata | null): Promise<Uint8Array | NoStill> {
  if (o.size >= MAX_VIDEO_BYTES) return "too_large";
  if ((meta?.durationMs ?? 0) > MAX_VIDEO_MS) return "too_long";
  if (!env.MEDIA) return "unavailable";
  // The first frame is often black or a blur; a second in is the first real one.
  const time = (meta?.durationMs ?? 0) >= 2000 ? "1s" : "0s";
  const res = await env.MEDIA.input(await o.stream())
    .transform({ width: STILLS[1].size, height: STILLS[1].size, fit: "scale-down" })
    .output({ mode: "frame", time, format: "jpg" })
    .response();
  return new Uint8Array(await res.arrayBuffer());
}

export async function makeStills(env: Env, o: Original, meta: MediaMetadata | null): Promise<Stills> {
  const icon = (reason: NoStill): Stills => ({ still: "icon", reason, files: [] });
  if (!env.IMAGES) return icon("unavailable");
  try {
    const video = o.type.startsWith("video/");
    const from = video ? await frame(env, o, meta) : await picture(o, meta);
    if (typeof from === "string") return icon(from);
    const { bytes, turn } = from instanceof Uint8Array ? { bytes: from, turn: undefined } : from;
    const files: MadeFile[] = [];
    for (const s of STILLS) {
      const input = env.IMAGES.input(streamOf(bytes));
      const out = await (turn ? input.transform(turn) : input).transform({ width: s.size, height: s.size, fit: "scale-down" }).output({ format: "image/webp", quality: s.quality });
      const file = bareWebp(new Uint8Array(await out.response().arrayBuffer()));
      const dims = await env.IMAGES.info(streamOf(file));
      files.push({ kind: s.kind, mime: "image/webp", width: "width" in dims ? dims.width : s.size, height: "height" in dims ? dims.height : s.size, bytes: file });
    }
    const info = await env.IMAGES.info(streamOf(bytes));
    return { still: "ready", files, width: "width" in info ? info.width : 0, height: "height" in info ? info.height : 0 };
  } catch (err) {
    const reason = refusal(err);
    if (reason) return icon(reason);
    throw err;
  }
}

/**
 * Whether a video needs a preview to play everywhere: anything but H.264, and
 * short enough that the preview is the whole of it. A preview is billed by the
 * second, so a video every browser plays is not made again.
 */
export function needsClip(size: number, meta: MediaMetadata | null): boolean {
  const ms = meta?.durationMs ?? 0;
  return size < MAX_VIDEO_BYTES && ms > 0 && ms <= MAX_CLIP_MS && !/^avc[1-4]$/.test(meta?.videoCodec ?? "");
}

/** The preview of a video, or null when the service refuses it: then the original is what plays. */
export async function makeClip(env: Env, o: Original, meta: MediaMetadata): Promise<MadeFile | null> {
  if (!env.MEDIA) return null;
  const [w, h] = [meta.width ?? CLIP_EDGE, meta.height ?? CLIP_EDGE];
  const scale = Math.min(1, CLIP_EDGE / Math.max(w, h));
  try {
    const res = await env.MEDIA.input(await o.stream())
      .transform({ width: CLIP_EDGE, height: CLIP_EDGE, fit: "scale-down" })
      .output({ mode: "video", time: "0s", duration: `${Math.max(1, Math.ceil(meta.durationMs! / 1000))}s`, audio: true })
      .response();
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (await tells(bytes, meta)) {
      console.error(JSON.stringify({ level: "error", msg: "photos.preview_tells", assetType: o.type }));
      return null;
    }
    return { kind: "video_preview", mime: "video/mp4", width: Math.round(w * scale), height: Math.round(h * scale), bytes };
  } catch (err) {
    if (refusal(err)) return null;
    throw err;
  }
}
