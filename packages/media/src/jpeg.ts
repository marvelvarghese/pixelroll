import { readExifBlock, TAG } from "./exif.js";
import { ascii, utf8, view, type ByteSource } from "./source.js";
import { Tiff } from "./tiff.js";
import type { EmbeddedJpeg, MediaMetadata } from "./types.js";
import { applyXmp, Xmp } from "./xmp.js";

const XMP_ID = "http://ns.adobe.com/xap/1.0/\0";

interface Segment {
  marker: number;
  /** Of the payload, after the length. */
  at: number;
  length: number;
}

/** The segments before the picture itself, up to and with the frame header. */
async function segments(src: ByteSource, base: number): Promise<{ list: Segment[]; frame: { width: number; height: number; marker: number } | null }> {
  const list: Segment[] = [];
  const soi = await src.read(base, 2);
  if (soi[0] !== 0xff || soi[1] !== 0xd8) return { list, frame: null };
  let at = base + 2;
  for (let i = 0; i < 500; i++) {
    let h = await src.read(at, 4);
    if (h.length < 4 || h[0] !== 0xff) break;
    if (h[1] === 0xff) { // a fill byte
      at++;
      continue;
    }
    const marker = h[1]!;
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { // no length
      at += 2;
      continue;
    }
    const length = view(h).getUint16(2) - 2;
    if (length < 0) break;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      h = await src.read(at + 4, 5);
      if (h.length < 5) break;
      return { list, frame: { height: view(h).getUint16(1), width: view(h).getUint16(3), marker } };
    }
    list.push({ marker, at: at + 4, length });
    at += 4 + length;
  }
  return { list, frame: null };
}

/**
 * The JPEG at `offset`, if it is a picture a viewer can show. RAW formats also
 * keep their sensor data as lossless JPEG, which nothing here decodes.
 */
export async function embeddedJpeg(src: ByteSource, offset: number, length: number): Promise<EmbeddedJpeg | null> {
  if (length < 100 || offset < 0 || offset + length > src.size) return null;
  const { list, frame } = await segments(src, offset);
  if (!frame || frame.marker > 0xc2 || !frame.width || !frame.height) return null;
  let orientation: number | null = null;
  for (const s of list) {
    if (s.marker !== 0xe1 || ascii(await src.read(s.at, 6)) !== "Exif\0\0") continue;
    const tiff = await Tiff.open(src, s.at + 6);
    const o = await (tiff ? await tiff.ifd(tiff.first) : null)?.number(TAG.orientation);
    if (o !== undefined && o >= 1 && o <= 8) orientation = o;
  }
  return { offset, length, width: frame.width, height: frame.height, orientation };
}

export async function readJpeg(out: MediaMetadata, src: ByteSource, base = 0): Promise<void> {
  const { list, frame } = await segments(src, base);
  if (frame) {
    out.width = frame.width;
    out.height = frame.height;
  }
  const previews: EmbeddedJpeg[] = [];
  let xmp: Xmp | null = null;
  for (const s of list) {
    if (s.marker === 0xe1 && s.length > 14) {
      const id = ascii(await src.read(s.at, 29));
      if (id.startsWith("Exif\0")) {
        const block = await readExifBlock(out, src, s.at + 6);
        // IFD1 is the thumbnail: small, but better than nothing for a photo too big to decode.
        const ifd1 = block && block.ifd0.next ? await block.tiff.ifd(block.ifd0.next) : null;
        const at = await ifd1?.number(TAG.jpegOffset);
        const length = await ifd1?.number(TAG.jpegLength);
        const thumb = at && length ? await embeddedJpeg(src, s.at + 6 + at, length) : null;
        if (thumb) previews.push(thumb);
      } else if (id === XMP_ID && !xmp) {
        xmp = new Xmp(utf8(await src.read(s.at + 29, s.length - 29)));
      }
    } else if (s.marker === 0xe2 && s.length > 16 && ascii(await src.read(s.at, 4)) === "MPF\0") {
      previews.push(...(await multiPicture(src, s.at + 4)));
    }
  }
  if (xmp) applyXmp(out, xmp);
  const motion = await findMotion(src, xmp);
  if (motion) out.motion = motion;
  if (previews.length) out.previews = previews;
}

/** CIPA multi-picture format: cameras keep a screen-sized copy after a large photo. */
async function multiPicture(src: ByteSource, base: number): Promise<EmbeddedJpeg[]> {
  const tiff = await Tiff.open(src, base);
  const b = await (tiff ? await tiff.ifd(tiff.first) : null)?.raw(0xb002, 16 * 64);
  const out: EmbeddedJpeg[] = [];
  if (!tiff || !b) return out;
  for (let i = 16; i + 16 <= b.length; i += 16) { // the first is the photo itself
    const v = view(b.subarray(i, i + 16));
    // Types 0x010001 and 0x010002 are previews; others are depth or gain maps, or other pictures.
    if ((v.getUint32(0, tiff.le) & 0xffffff) >>> 16 !== 1) continue;
    const j = await embeddedJpeg(src, base + v.getUint32(8, tiff.le), v.getUint32(4, tiff.le));
    if (j) out.push(j);
  }
  return out;
}

/**
 * The video of a motion photo. Google's and newer Samsung files say in XMP how
 * long what follows the picture is; older Samsung files have a trailer. Either
 * is believed only when a video really starts there.
 */
export async function findMotion(src: ByteSource, xmp: Xmp | null): Promise<{ offset: number; length: number } | null> {
  const isVideo = async (offset: number, length: number) =>
    offset > 0 && length > 16 && offset + length <= src.size && ascii(await src.read(offset + 4, 4)) === "ftyp" ? { offset, length } : null;
  if (xmp) {
    const items = xmp.containerItems();
    const at = items.findIndex((i) => i.semantic === "MotionPhoto");
    if (at > 0) {
      const after = items.slice(at + 1).reduce((n, i) => n + i.length + i.padding, 0);
      const found = await isVideo(src.size - after - items[at]!.length, items[at]!.length);
      if (found) return found;
    }
    const back = Number(xmp.get("GCamera:MicroVideoOffset") ?? 0);
    const found = back > 0 ? await isVideo(src.size - back, back) : null;
    if (found) return found;
  }
  const tail = await src.read(Math.max(0, src.size - 8), 8);
  if (ascii(tail, 4) !== "SEFT") return null;
  const dirLength = view(tail).getUint32(0, true);
  const dirAt = src.size - 8 - dirLength;
  const dir = dirLength < 64 * 1024 && dirAt > 0 ? await src.read(dirAt, dirLength) : new Uint8Array(0);
  if (dir.length < 12 || ascii(dir, 0, 4) !== "SEFH") return null;
  const v = view(dir);
  const count = Math.min(v.getUint32(8, true), 100);
  for (let i = 0; i < count && 12 + (i + 1) * 12 <= dir.length; i++) {
    const o = 12 + i * 12;
    if (v.getUint16(o + 2, true) !== 0x0a30) continue;
    const at = dirAt - v.getUint32(o + 4, true);
    const length = v.getUint32(o + 8, true);
    const head = await src.read(at, 8);
    if (head.length < 8) return null;
    const skip = 8 + view(head).getUint32(4, true);
    return isVideo(at + skip, length - skip);
  }
  return null;
}
