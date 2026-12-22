// A small EXIF reader for JPEG (TIFF in an APP1 segment): the fields the
// timeline and the Immich surface need. No dependencies; reads at most the
// first 256 KB of the file, where EXIF lives.

export interface Exif {
  make?: string;
  model?: string;
  lensModel?: string;
  orientation?: number;
  /** Local capture time as written by the camera, "YYYY-MM-DDTHH:MM:SS". */
  dateTimeOriginal?: string;
  /** "+05:30", when the camera wrote OffsetTimeOriginal. */
  offsetTimeOriginal?: string;
  width?: number;
  height?: number;
  fNumber?: number;
  exposureTime?: string;
  iso?: number;
  focalLength?: number;
  gps?: { lat: number; lon: number };
}

export const EXIF_SCAN_BYTES = 256 * 1024;

const TAGS: Record<number, keyof Exif | "exifIfd" | "gpsIfd"> = {
  0x010f: "make",
  0x0110: "model",
  0x0112: "orientation",
  0x8769: "exifIfd",
  0x8825: "gpsIfd",
  0x9003: "dateTimeOriginal",
  0x9011: "offsetTimeOriginal",
  0xa002: "width",
  0xa003: "height",
  0x829d: "fNumber",
  0x829a: "exposureTime",
  0x8827: "iso",
  0x920a: "focalLength",
  0xa434: "lensModel",
};

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

/** Returns the TIFF block of a JPEG's EXIF APP1 segment, or null. */
function tiffBlock(buf: Uint8Array): DataView | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1]!;
    if (marker === 0xda || marker === 0xd9) return null; // start of scan / end: no EXIF
    const len = (buf[i + 2]! << 8) | buf[i + 3]!;
    if (marker === 0xe1 && len >= 8 && buf[i + 4] === 0x45 && buf[i + 5] === 0x78 && buf[i + 6] === 0x69 && buf[i + 7] === 0x66) {
      const start = i + 10;
      const end = Math.min(buf.length, i + 2 + len);
      return new DataView(buf.buffer, buf.byteOffset + start, Math.max(0, end - start));
    }
    i += 2 + len;
  }
  return null;
}

export function readExif(input: Uint8Array): Exif | null {
  const v = tiffBlock(input);
  if (!v || v.byteLength < 8) return null;
  const le = v.getUint16(0) === 0x4949;
  if (!le && v.getUint16(0) !== 0x4d4d) return null;
  const u16 = (o: number) => v.getUint16(o, le);
  const u32 = (o: number) => v.getUint32(o, le);
  const out: Exif = {};
  const raw: Record<string, unknown> = {};

  const value = (type: number, count: number, at: number): unknown => {
    const size = (TYPE_SIZE[type] ?? 1) * count;
    const o = size > 4 ? u32(at) : at;
    if (o + size > v.byteLength) return undefined;
    switch (type) {
      case 2: {
        let s = "";
        for (let k = 0; k < count; k++) {
          const c = v.getUint8(o + k);
          if (c === 0) break;
          s += String.fromCharCode(c);
        }
        return s.trim();
      }
      case 3:
        return count === 1 ? u16(o) : Array.from({ length: count }, (_, k) => u16(o + 2 * k));
      case 4:
        return count === 1 ? u32(o) : Array.from({ length: count }, (_, k) => u32(o + 4 * k));
      case 5:
        return Array.from({ length: count }, (_, k) => [u32(o + 8 * k), u32(o + 8 * k + 4)] as [number, number]);
      default:
        return undefined;
    }
  };

  const walk = (ifd: number, depth: number, gps: boolean) => {
    if (depth > 2 || ifd + 2 > v.byteLength) return;
    const n = u16(ifd);
    for (let k = 0; k < n && ifd + 2 + 12 * (k + 1) <= v.byteLength; k++) {
      const e = ifd + 2 + 12 * k;
      const tag = u16(e);
      const val = value(u16(e + 2), u32(e + 4), e + 8);
      if (gps) {
        raw[`gps${tag}`] = val;
        continue;
      }
      const name = TAGS[tag];
      if (name === "exifIfd" && typeof val === "number") walk(val, depth + 1, false);
      else if (name === "gpsIfd" && typeof val === "number") walk(val, depth + 1, true);
      else if (name) raw[name] = val;
    }
  };
  walk(u32(4), 0, false);

  const str = (k: string) => (typeof raw[k] === "string" && raw[k] ? (raw[k] as string) : undefined);
  const num = (k: string) => (typeof raw[k] === "number" ? (raw[k] as number) : undefined);
  const rat = (k: string) => {
    const r = raw[k] as [number, number][] | undefined;
    return r?.[0] && r[0][1] ? r[0][0] / r[0][1] : undefined;
  };
  if (str("make")) out.make = str("make")!;
  if (str("model")) out.model = str("model")!;
  if (str("lensModel")) out.lensModel = str("lensModel")!;
  if (num("orientation")) out.orientation = num("orientation")!;
  const dto = str("dateTimeOriginal");
  if (dto && /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(dto)) out.dateTimeOriginal = `${dto.slice(0, 10).replace(/:/g, "-")}T${dto.slice(11)}`;
  const off = str("offsetTimeOriginal");
  if (off && /^[+-]\d{2}:\d{2}$/.test(off)) out.offsetTimeOriginal = off;
  if (num("width")) out.width = num("width")!;
  if (num("height")) out.height = num("height")!;
  if (rat("fNumber")) out.fNumber = Math.round(rat("fNumber")! * 10) / 10;
  const exp = (raw.exposureTime as [number, number][] | undefined)?.[0];
  if (exp && exp[1]) out.exposureTime = exp[0] === 1 ? `1/${exp[1]}` : `${exp[0] / exp[1]}`;
  if (num("iso")) out.iso = num("iso")!;
  if (rat("focalLength")) out.focalLength = Math.round(rat("focalLength")!);

  const dms = (r: unknown) => {
    const a = r as [number, number][] | undefined;
    if (!a || a.length < 3 || a.some(([, d]) => !d)) return undefined;
    return a[0]![0] / a[0]![1] + a[1]![0] / a[1]![1] / 60 + a[2]![0] / a[2]![1] / 3600;
  };
  const lat = dms(raw.gps2);
  const lon = dms(raw.gps4);
  if (lat !== undefined && lon !== undefined) {
    const sl = raw.gps1 === "S" ? -1 : 1;
    const so = raw.gps3 === "W" ? -1 : 1;
    const g = { lat: Math.round(sl * lat * 1e6) / 1e6, lon: Math.round(so * lon * 1e6) / 1e6 };
    if (Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180) out.gps = g;
  }
  return out;
}

/** Epoch ms of the capture, using the camera's offset if it wrote one, else the fallback tz offset. */
export function takenAtMs(exif: Exif | null, fallbackMs: number): number {
  if (!exif?.dateTimeOriginal) return fallbackMs;
  const t = Date.parse(`${exif.dateTimeOriginal}${exif.offsetTimeOriginal ?? "Z"}`);
  return Number.isFinite(t) ? t : fallbackMs;
}
