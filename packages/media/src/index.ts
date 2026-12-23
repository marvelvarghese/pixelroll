import { settleTakenAt, readExifBlock } from "./exif.js";
import { readHeif } from "./heif.js";
import { readJpeg } from "./jpeg.js";
import { readMovie } from "./quicktime.js";
import { readCr3, readRaf, readTiffFile } from "./raw.js";
import { ascii, bytesSource, utf8, view, type ByteSource } from "./source.js";
import { isRawType, sniff } from "./sniff.js";
import type { MediaMetadata } from "./types.js";
import { applyXmp, Xmp } from "./xmp.js";

export { bytesSource, rangedSource, ReadBudgetError, type ByteSource } from "./source.js";
export { formatOffset, offsetMinutes } from "./exif.js";
export { iso6709 } from "./quicktime.js";
export { extensionOf, isRawType, isSupportedType, isVideoType, sniff, typeOf } from "./sniff.js";
export { tiffOf } from "./raw.js";
export type { Container, EmbeddedBitmap, EmbeddedJpeg, Gps, MediaMetadata } from "./types.js";

/** PNG: `eXIf`, XMP in an `iTXt`, and the size in the first chunk. */
async function readPng(out: MediaMetadata, src: ByteSource): Promise<void> {
  let at = 8;
  let xmp: Xmp | null = null;
  for (let i = 0; i < 2000; i++) {
    const h = await src.read(at, 8);
    if (h.length < 8) break;
    const length = view(h).getUint32(0);
    const type = ascii(h, 4, 8);
    if (type === "IEND") break;
    if (type === "IHDR") {
      const v = view(await src.read(at + 8, 8));
      if (v.byteLength === 8) [out.width, out.height] = [v.getUint32(0), v.getUint32(4)];
    } else if (type === "eXIf") await readExifBlock(out, src, at + 8);
    else if (type === "iTXt" && length < 1024 * 1024) {
      const b = await src.read(at + 8, length);
      // keyword\0 compressed? method language\0 translated\0 text; XMP is never compressed
      if (ascii(b, 0, 18) === "XML:com.adobe.xmp\0" && b[18] === 0) xmp = new Xmp(utf8(b.subarray(b.indexOf(0, b.indexOf(0, 20) + 1) + 1)));
    }
    at += 12 + length;
  }
  if (xmp) applyXmp(out, xmp);
}

async function readWebp(out: MediaMetadata, src: ByteSource): Promise<void> {
  let at = 12;
  let xmp: Xmp | null = null;
  for (let i = 0; i < 2000; i++) {
    const h = await src.read(at, 18);
    if (h.length < 8) break;
    const v = view(h);
    const type = ascii(h, 0, 4);
    const length = v.getUint32(4, true);
    const u24 = (o: number) => v.getUint16(o, true) | (h[o + 2]! << 16);
    if (type === "VP8X" && h.length === 18) [out.width, out.height] = [u24(12) + 1, u24(15) + 1];
    else if (type === "VP8L" && !out.width && h.length === 18) {
      const bits = v.getUint32(9, true);
      [out.width, out.height] = [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
    } else if (type === "VP8 " && !out.width && h.length === 18) [out.width, out.height] = [v.getUint16(14, true) & 0x3fff, view(await src.read(at + 16, 2)).getUint16(0, true) & 0x3fff];
    else if (type === "EXIF") {
      const jpegStyle = ascii(await src.read(at + 8, 6)) === "Exif\0\0";
      await readExifBlock(out, src, at + 8 + (jpegStyle ? 6 : 0));
    } else if (type === "XMP " && length < 1024 * 1024) xmp = new Xmp(utf8(await src.read(at + 8, length)));
    at += 8 + length + (length % 2);
  }
  if (xmp) applyXmp(out, xmp);
}

/**
 * Everything a file says about itself, from ranged reads. `type` is the media
 * type it was uploaded as, which tells RAW formats apart where their bytes do
 * not. Null when the bytes are not a photo or video we know. A damaged part is
 * skipped: what was read before it is kept.
 */
export async function readMetadata(src: ByteSource, type = ""): Promise<MediaMetadata | null> {
  const container = sniff(await src.read(0, 32));
  if (!container) return null;
  const video = container === "mp4" || container === "quicktime";
  const raw = container === "cr3" || container === "raf" || (container === "tiff" && isRawType(type));
  const out: MediaMetadata = { container, kind: video ? "video" : raw ? "raw" : "image" };
  try {
    if (video) await readMovie(out, src);
    else if (container === "jpeg") await readJpeg(out, src);
    else if (container === "png") await readPng(out, src);
    else if (container === "webp") await readWebp(out, src);
    else if (container === "heif" || container === "avif") await readHeif(out, src);
    else if (container === "cr3") await readCr3(out, src);
    else if (container === "raf") await readRaf(out, src);
    else if (container === "tiff") await readTiffFile(out, src, type);
    else if (container === "gif") {
      const v = view(await src.read(6, 4));
      if (v.byteLength === 4) [out.width, out.height] = [v.getUint16(0, true), v.getUint16(2, true)];
    }
  } catch (err) {
    // A length that points outside its block; anything else is ours to know about.
    if (!(err instanceof RangeError)) throw err;
  }
  settleTakenAt(out);
  // Some older sensors (Fujifilm's SuperCCD, the Nikon D1X) have pixels twice
  // as tall as wide, and state how many there are, not the picture's shape.
  if (raw && out.width && out.height && out.width > out.height * 2.5) out.height *= 2;
  if (out.orientation && out.orientation >= 5 && out.width && out.height) [out.width, out.height] = [out.height, out.width];
  return out;
}

/** For tests and small files. */
export const readMetadataOf = (bytes: Uint8Array, type?: string): Promise<MediaMetadata | null> => readMetadata(bytesSource(bytes), type);
