import { readExifBlock, readTags, TAG, type ExifBlock } from "./exif.js";
import { boxes, child, content, descend } from "./isobmff.js";
import { embeddedJpeg, readJpeg } from "./jpeg.js";
import { ascii, bytesSource, utf8, view, type ByteSource } from "./source.js";
import { isRawType } from "./sniff.js";
import { Tiff, type Ifd } from "./tiff.js";
import type { EmbeddedBitmap, EmbeddedJpeg, MediaMetadata } from "./types.js";
import { applyXmp, Xmp } from "./xmp.js";

// RAW: we never decode the sensor's data. Every camera also puts a finished
// JPEG in the file, and finding it is what this does.

/** DNG, NEF, ARW, CR2, PEF, SRW, ORF, RW2 …: TIFF with the maker's additions. */
export async function readTiffFile(out: MediaMetadata, src: ByteSource, type: string): Promise<void> {
  const raw = isRawType(type);
  const block = await readExifBlock(out, src);
  if (!block) return;
  const { tiff, ifd0 } = block;
  const ifds: Ifd[] = [ifd0];
  const children: number[] = [];
  let next = ifd0.next;
  while (next && ifds.length < 12) {
    const ifd = await tiff.ifd(next);
    if (!ifd) break;
    ifds.push(ifd);
    next = ifd.next;
  }
  for (const i of [...ifds]) children.push(...(await i.numbers(TAG.subIfds, 16)));
  for (const at of children.slice(0, 16)) {
    const ifd = await tiff.ifd(at);
    if (ifd) ifds.push(ifd);
  }
  await size(out, ifds, block, raw);
  const packet = await ifd0.raw(TAG.xmp);
  if (packet) applyXmp(out, new Xmp(utf8(packet)));
  if (!raw) return;

  const found: EmbeddedJpeg[] = [];
  const add = async (offset: number | undefined, length: number | undefined) => {
    if (!offset || !length || found.some((f) => f.offset === offset)) return;
    const j = await embeddedJpeg(src, offset, length);
    if (j) found.push(j);
  };
  for (const i of ifds) {
    await add(await i.number(TAG.jpegOffset), await i.number(TAG.jpegLength));
    const strips = i.entries.get(TAG.stripOffsets);
    if (strips?.count === 1 && [6, 7, 99].includes((await i.number(TAG.compression)) ?? 0)) await add(await i.number(TAG.stripOffsets), await i.number(TAG.stripBytes));
  }
  if (type === "image/x-panasonic-rw2") await panasonic(out, ifd0, add);
  await makerPreviews(src, block, add);
  if (found.length) out.previews = found;
  else {
    const b = await bitmap(ifds);
    if (b) out.bitmap = b;
  }
}

/** RW2 has its own tags where others have TIFF's; the JPEG is one tag's value. */
async function panasonic(out: MediaMetadata, ifd0: Ifd, add: (offset?: number, length?: number) => Promise<void>): Promise<void> {
  const [top, left, bottom, right] = [await ifd0.number(4), await ifd0.number(5), await ifd0.number(6), await ifd0.number(7)];
  if (right && bottom) [out.width, out.height] = [right - (left ?? 0), bottom - (top ?? 0)];
  const iso = await ifd0.number(0x0017);
  if (iso && !out.iso) out.iso = iso;
  const jpeg = ifd0.entries.get(0x002e);
  if (jpeg) await add(jpeg.at, jpeg.bytes);
}

async function bitmap(ifds: Ifd[]): Promise<EmbeddedBitmap | null> {
  let best: EmbeddedBitmap | null = null;
  for (const i of ifds) {
    const plain = ((await i.number(TAG.compression)) ?? 1) === 1 && (await i.number(TAG.photometric)) === 2;
    const bits = await i.numbers(0x0102, 8);
    if (!plain || bits.length !== 3 || bits.some((n) => n !== 8)) continue;
    const [width, height] = [(await i.number(TAG.width)) ?? 0, (await i.number(TAG.height)) ?? 0];
    const [at, lengths] = [await i.numbers(TAG.stripOffsets), await i.numbers(TAG.stripBytes)];
    const total = lengths.reduce((n, l) => n + l, 0);
    if (!width || !height || at.length !== lengths.length || total !== width * height * 3 || total > 12 * 1024 * 1024) continue;
    if (!best || width > best.width) best = { width, height, strips: at.map((offset, k) => ({ offset, length: lengths[k]! })) };
  }
  return best;
}

/** A TIFF file around plain RGB pixels, which an image decoder can open. */
export function tiffOf(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const tags: [number, number, number, number][] = [
    [0x0100, 4, 1, width], [0x0101, 4, 1, height], [0x0102, 3, 3, 8 + 2 + 10 * 12 + 4], [0x0103, 3, 1, 1], [0x0106, 3, 1, 2],
    [0x0111, 4, 1, 144], [0x0115, 3, 1, 3], [0x0116, 4, 1, height], [0x0117, 4, 1, rgb.byteLength], [0x011c, 3, 1, 1],
  ];
  const out = new Uint8Array(144 + rgb.byteLength);
  const v = view(out);
  v.setUint32(0, 0x49492a00);
  v.setUint32(4, 8, true);
  v.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, count, value], i) => {
    const o = 10 + i * 12;
    v.setUint16(o, tag, true);
    v.setUint16(o + 2, type, true);
    v.setUint32(o + 4, count, true);
    v.setUint32(o + 8, value, true);
  });
  for (let i = 0; i < 3; i++) v.setUint16(134 + i * 2, 8, true);
  out.set(rgb, 144);
  return out;
}

/** Olympus, Pentax and Nikon keep a preview in the maker note. */
async function makerPreviews(src: ByteSource, block: ExifBlock, add: (offset?: number, length?: number) => Promise<void>): Promise<void> {
  const note = block.exif?.entries.get(TAG.makerNote);
  if (!note || note.bytes < 32) return;
  const head = await src.read(note.at, 16);
  const id = ascii(head);
  if (id.startsWith("OLYMPUS\0") || id.startsWith("OM SYSTEM\0")) {
    const start = id.startsWith("OLYMPUS\0") ? 12 : 16;
    const t = Tiff.at(src, note.at, head[start - 4] === 0x49, start);
    const settings = await (await t.ifd(start))?.number(0x2020);
    const ifd = settings ? await t.ifd(settings) : null;
    const at = await ifd?.number(0x0101);
    if (at) await add(note.at + at, await ifd?.number(0x0102));
  } else if (id.startsWith("OLYMP\0")) { // before 2006: offsets count from the file's TIFF header
    const ifd = await Tiff.at(src, 0, block.tiff.le, 0).ifd(note.at + 8);
    await add(await ifd?.number(0x0088), await ifd?.number(0x0089));
    const small = ifd?.entries.get(0x0100);
    if (small) await add(small.at, small.bytes);
  } else if (id.startsWith("Nikon\0")) {
    const t = await Tiff.open(src, note.at + 10);
    const preview = await (t ? await t.ifd(t.first) : null)?.number(0x0011);
    const ifd = preview ? await t!.ifd(preview) : null;
    const at = await ifd?.number(TAG.jpegOffset);
    if (at) await add(note.at + 10 + at, await ifd?.number(TAG.jpegLength));
  } else if (id.startsWith("PENTAX \0") || id.startsWith("AOC\0")) {
    const own = id.startsWith("PENTAX");
    const start = own ? 10 : 6;
    const le = own ? head[8] === 0x49 : head[4] === 0x49 || (head[4] !== 0x4d && block.tiff.le);
    const t = Tiff.at(src, own ? note.at : 0, le, start);
    const ifd = await t.ifd(own ? start : note.at + start);
    const at = await ifd?.number(0x0004);
    if (at) await add((own ? note.at : 0) + at, await ifd?.number(0x0003));
  }
}

/** The photo's size, not a preview's: the crop a DNG states, what EXIF says, or the largest picture in the file. */
async function size(out: MediaMetadata, ifds: Ifd[], block: ExifBlock, raw: boolean): Promise<void> {
  let best: [number, number] | null = null;
  for (const i of ifds) {
    const crop = await i.numbers(TAG.defaultCropSize);
    if (crop.length === 2 && crop.every((n) => n > 0)) {
      best = [Math.round(crop[0]!), Math.round(crop[1]!)];
      break;
    }
    const [w, h] = [await i.number(TAG.width), await i.number(TAG.height)];
    if (w && h && (!best || w * h > best[0] * best[1])) best = [w, h];
    if (!raw) break; // a TIFF's first page is the photo
  }
  const [ew, eh] = [await block.exif?.number(TAG.exifWidth), await block.exif?.number(TAG.exifHeight)];
  if (raw && ew && eh && (!best || ew * eh > best[0] * best[1])) best = [ew, eh];
  if (best) [out.width, out.height] = best;
}

/** Fujifilm RAF: a fixed header, then a whole JPEG with the EXIF in it. */
export async function readRaf(out: MediaMetadata, src: ByteSource): Promise<void> {
  const h = await src.read(84, 24);
  if (h.length < 24) return;
  const v = view(h);
  const [offset, length] = [v.getUint32(0), v.getUint32(4)];
  const j = await embeddedJpeg(src, offset, length);
  if (!j) return;
  await readJpeg(out, src, offset);
  delete out.motion;
  out.previews = [j];
  // The sensor's size is in the RAF's own directory: tag 0x0111, height then width.
  const [dirAt, dirLength] = [v.getUint32(8), v.getUint32(12)];
  const d = dirLength < 1024 * 1024 ? await src.read(dirAt, dirLength) : new Uint8Array(0);
  if (d.length < 4) return;
  const dv = view(d);
  for (let i = 0, at = 4; i < Math.min(dv.getUint32(0), 256) && at + 4 <= d.length; i++) {
    const [tag, n] = [dv.getUint16(at), dv.getUint16(at + 2)];
    if (tag === 0x0111 && n >= 4 && at + 8 <= d.length) {
      const [height, width] = [dv.getUint16(at + 4), dv.getUint16(at + 6)];
      if (width * height > (out.width ?? 0) * (out.height ?? 0)) [out.width, out.height] = [width, height];
      return;
    }
    at += 4 + n;
  }
}

const CANON = "85c0b687820f11e08111f4ce462b6a48";
const PREVIEW = "eaf42b5e1c984b88b9fbb7dc406e4d16";

/** Canon CR3: ISO boxes, with each EXIF directory in one of its own. */
export async function readCr3(out: MediaMetadata, src: ByteSource): Promise<void> {
  const root = { at: 0, end: src.size };
  const moov = await child(src, root, "moov");
  if (!moov) return;
  const previews: EmbeddedJpeg[] = [];
  for await (const b of boxes(src, moov.at, moov.end)) {
    if (b.uuid !== CANON) continue;
    const dirs: Record<string, Ifd | null> = {};
    for await (const c of boxes(src, b.at, b.end)) {
      if (c.type === "THMB") {
        const h = await src.read(c.at, 16);
        const j = h.length === 16 ? await embeddedJpeg(src, c.at + 16, view(h).getUint32(8)) : null;
        if (j) previews.push(j);
      }
      if (!/^CMT[124]$/.test(c.type)) continue;
      const block = await content(src, c);
      const t = block && (await Tiff.open(bytesSource(block)));
      dirs[c.type] = t ? await t.ifd(t.first) : null;
    }
    await readTags(out, dirs.CMT1 ?? null, dirs.CMT2 ?? null, dirs.CMT4 ?? null);
    const [w, h] = [await dirs.CMT2?.number(TAG.exifWidth), await dirs.CMT2?.number(TAG.exifHeight)];
    if (w && h) [out.width, out.height] = [w, h];
  }
  for await (const b of boxes(src, 0, src.size)) {
    if (b.uuid === "be7acfcb97a942e89c71999491e3afac") {
      const packet = await content(src, b, 1024 * 1024);
      if (packet) applyXmp(out, new Xmp(utf8(packet)));
    }
    if (b.uuid !== PREVIEW) continue;
    const prvw = await child(src, b, "PRVW", 8);
    const h = prvw ? await src.read(prvw.at, 16) : null;
    const j = prvw && h?.length === 16 ? await embeddedJpeg(src, prvw.at + 16, view(h).getUint32(12)) : null;
    if (j) previews.push(j);
  }
  // The first track is one sample long: the full-size JPEG.
  const stbl = await descend(src, await child(src, moov, "trak"), "mdia", "minf", "stbl");
  const stsz = await content(src, await child(src, stbl, "stsz"), 1024);
  const co64 = await content(src, await child(src, stbl, "co64"), 1024);
  if (stsz && co64 && stsz.length >= 12 && co64.length >= 16) {
    const length = view(stsz).getUint32(4) || (stsz.length >= 16 ? view(stsz).getUint32(12) : 0);
    const j = await embeddedJpeg(src, view(co64).getUint32(8) * 2 ** 32 + view(co64).getUint32(12), length);
    if (j) previews.push(j);
  }
  if (previews.length) out.previews = previews;
}
