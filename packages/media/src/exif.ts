import { ascii, type ByteSource } from "./source.js";
import { Tiff, type Ifd } from "./tiff.js";
import type { Gps, MediaMetadata } from "./types.js";

// EXIF: the tags of a TIFF block's first IFD, its Exif IFD and its GPS IFD,
// in PixelRoll's words.

export const TAG = {
  subfileType: 0x00fe, width: 0x0100, height: 0x0101, compression: 0x0103, photometric: 0x0106, description: 0x010e, make: 0x010f, model: 0x0110,
  stripOffsets: 0x0111, orientation: 0x0112, stripBytes: 0x0117, software: 0x0131, dateTime: 0x0132, subIfds: 0x014a,
  jpegOffset: 0x0201, jpegLength: 0x0202, xmp: 0x02bc, rating: 0x4746, exifIfd: 0x8769, gpsIfd: 0x8825,
  exposureTime: 0x829a, fNumber: 0x829d, iso: 0x8827, dateTimeOriginal: 0x9003, dateTimeDigitized: 0x9004, offsetTime: 0x9010, offsetTimeOriginal: 0x9011, subSecTimeOriginal: 0x9291,
  focalLength: 0x920a, makerNote: 0x927c, exifWidth: 0xa002, exifHeight: 0xa003, focalLength35: 0xa405, lensModel: 0xa434,
  defaultCropSize: 0xc620,
} as const;

const DATE_RE = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;
const OFFSET_RE = /^([+-])(\d{2}):(\d{2})$/;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** "2023:05:01 10:00:00" → "2023-05-01T10:00:00"; undefined for the zeros a camera with no clock writes. */
export function wallClock(s: string | undefined): string | undefined {
  const m = s ? DATE_RE.exec(s) : null;
  if (!m) return undefined;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const t = Date.parse(`${iso}Z`);
  // Date.parse takes 31 April; writing it back shows it.
  return Number.isFinite(t) && Number(m[1]) >= 1826 && new Date(t).toISOString().startsWith(iso) ? iso : undefined;
}

export function offsetMinutes(offset: string): number | null {
  const m = OFFSET_RE.exec(offset);
  if (!m) return null;
  const min = Number(m[2]) * 60 + Number(m[3]);
  return min > 14 * 60 || Number(m[3]) > 59 ? null : m[1] === "-" ? -min : min;
}

export function formatOffset(minutes: number): string {
  const a = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

/** Sets `takenAt` from the wall clock and its offset. */
export function settleTakenAt(out: MediaMetadata): void {
  if (out.dateTimeOriginal) out.takenAt = Date.parse(`${out.dateTimeOriginal}${out.offsetTimeOriginal ?? "Z"}`) + (out.subSecond ?? 0);
}

export function validGps(lat: number, lon: number, alt?: number): Gps | undefined {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  if (lat === 0 && lon === 0) return undefined; // no fix, written as zeros
  return { lat: round(lat, 6), lon: round(lon, 6), ...(alt !== undefined && Number.isFinite(alt) ? { alt: round(alt, 1) } : {}) };
}

/** The camera's settings, dates and place. */
export async function readTags(out: MediaMetadata, ifd0: Ifd | null, exif: Ifd | null, gps: Ifd | null): Promise<void> {
  const set = <K extends keyof MediaMetadata>(k: K, v: MediaMetadata[K] | undefined) => {
    if (v !== undefined && out[k] === undefined) out[k] = v;
  };
  if (ifd0) {
    set("make", await ifd0.text(TAG.make));
    set("model", await ifd0.text(TAG.model));
    set("software", await ifd0.text(TAG.software));
    const o = await ifd0.number(TAG.orientation);
    if (o !== undefined && o >= 1 && o <= 8) set("orientation", o);
    const d = await ifd0.text(TAG.description);
    // Some cameras write their own name, or spaces, where the description goes.
    if (d && !/^(OLYMPUS DIGITAL CAMERA|SONY DSC|KONICA MINOLTA|DCIM|\W+)/i.test(d)) set("description", d.slice(0, 5000));
    const r = await ifd0.number(TAG.rating);
    if (r !== undefined && r >= 1 && r <= 5) set("rating", r);
  }
  let written: string | undefined;
  let part: string | undefined;
  let offset: string | undefined;
  // DNGs from phones keep the camera's settings in the first directory, as TIFF/EP did.
  for (const from of [exif, ifd0]) {
    if (!from) continue;
    written ??= wallClock(await from.text(TAG.dateTimeOriginal)) ?? wallClock(await from.text(TAG.dateTimeDigitized));
    part ??= await from.text(TAG.subSecTimeOriginal);
    offset ??= (await from.text(TAG.offsetTimeOriginal)) ?? (await from.text(TAG.offsetTime));
    set("lensModel", (await from.text(TAG.lensModel))?.replace(/^-+$/, "") || undefined);
    const f = await from.number(TAG.fNumber);
    if (f) set("fNumber", round(f, 1));
    const e = await from.rational(TAG.exposureTime);
    if (e && e[0] && e[1]) {
      const s = e[0] / e[1];
      set("exposureTime", s < 0.3 ? `1/${Math.round(1 / s)}` : String(round(s, 1)));
    }
    const iso = await from.number(TAG.iso);
    // 65535 is "see another tag": the field has 16 bits.
    if (iso && iso !== 65535) set("iso", iso);
    const fl = await from.number(TAG.focalLength);
    if (fl) set("focalLength", round(fl, 1));
    const fl35 = await from.number(TAG.focalLength35);
    if (fl35) set("focalLength35", fl35);
  }
  if (exif) set("contentId", await appleContentId(exif));
  if (!written && ifd0) written = wallClock(await ifd0.text(TAG.dateTime));
  let utc: number | undefined;
  if (gps) {
    const dms = async (ref: number, val: number) => {
      const p = await gps.numbers(val);
      if (p.length < 3) return NaN;
      const [d, m, s] = p as [number, number, number];
      const deg = d + m / 60 + (Number.isFinite(s) ? s : 0) / 3600;
      return /^[SW]/i.test((await gps.text(ref)) ?? "") ? -deg : deg;
    };
    const alt = await gps.number(6);
    set("gps", validGps(await dms(1, 2), await dms(3, 4), alt === undefined ? undefined : (await gps.number(5)) === 1 ? -alt : alt));
    const day = (await gps.text(29))?.replace(/:/g, "-");
    const [h, m, s] = await gps.numbers(7);
    if (day && h !== undefined && m !== undefined) utc = Date.parse(`${day}T00:00:00Z`) + (h * 3600 + m * 60 + (Number.isFinite(s) ? s! : 0)) * 1000;
  }
  if (written && !out.dateTimeOriginal) {
    out.dateTimeOriginal = written;
    // Digits after the point: "5" is half a second.
    const digits = /^\d{1,9}/.exec(part ?? "")?.[0];
    if (digits) out.subSecond = Math.floor(Number(`0.${digits}`) * 1000);
    if (offset && offsetMinutes(offset) !== null) out.offsetTimeOriginal = offset;
    else if (utc !== undefined && Number.isFinite(utc)) {
      // The GPS clock is UTC. A fix can be minutes old, so it only counts when
      // the difference is close to a real offset (they are quarters of an hour).
      const diff = (Date.parse(`${written}Z`) - utc) / 60_000;
      const quarter = Math.round(diff / 15) * 15;
      if (Math.abs(diff - quarter) <= 3 && quarter >= -12 * 60 && quarter <= 14 * 60) out.offsetTimeOriginal = formatOffset(quarter);
    }
    // Before there was a tag for it, Nikon kept the clock's zone in its own notes.
    if (!out.offsetTimeOriginal && exif) set("offsetTimeOriginal", await nikonOffset(exif));
  }
}

/** Nikon's maker note, tag 0x24: minutes from UTC, and whether it was summer time. */
async function nikonOffset(exif: Ifd): Promise<string | undefined> {
  const e = exif.entries.get(TAG.makerNote);
  const b = e && e.bytes >= 32 ? await exif.raw(TAG.makerNote, 256 * 1024) : null;
  if (!b || ascii(b, 0, 6) !== "Nikon\0") return undefined;
  const src: ByteSource = { size: b.length, read: async (o, n) => b.subarray(o, o + n) };
  const t = await Tiff.open(src, 10);
  const clock = await (t ? await t.ifd(t.first) : null)?.raw(0x0024, 16);
  if (!t || !clock || clock.length < 4 || clock[2]! > 1) return undefined;
  const minutes = new DataView(clock.buffer, clock.byteOffset).getInt16(0, t.le) + clock[2]! * 60;
  return minutes % 15 === 0 && minutes >= -12 * 60 && minutes <= 14 * 60 ? formatOffset(minutes) : undefined;
}

/** Apple's maker note, tag 17: the id a Live Photo's still shares with its video. */
async function appleContentId(exif: Ifd): Promise<string | undefined> {
  const e = exif.entries.get(TAG.makerNote);
  const b = e && e.bytes >= 32 ? await exif.raw(TAG.makerNote, 256 * 1024) : null;
  if (!b || ascii(b, 0, 9) !== "Apple iOS") return undefined;
  const src: ByteSource = { size: b.length, read: async (o, n) => b.subarray(o, o + n) };
  const ifd = await Tiff.at(src, 0, b[12] === 0x49, 14).ifd(14);
  return ifd?.text(17);
}

export interface ExifBlock {
  tiff: Tiff;
  ifd0: Ifd;
  exif: Ifd | null;
}

/** Reads a whole EXIF block at `base` into `out`; null when there is none. */
export async function readExifBlock(out: MediaMetadata, src: ByteSource, base = 0): Promise<ExifBlock | null> {
  const tiff = await Tiff.open(src, base);
  const ifd0 = tiff ? await tiff.ifd(tiff.first) : null;
  if (!tiff || !ifd0) return null;
  const sub = async (tag: number) => {
    const at = await ifd0.number(tag);
    return at ? tiff.ifd(at) : null;
  };
  const exif = await sub(TAG.exifIfd);
  await readTags(out, ifd0, exif, await sub(TAG.gpsIfd));
  return { tiff, ifd0, exif };
}
