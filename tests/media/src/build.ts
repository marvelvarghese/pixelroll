// Files built byte by byte, for tests that need no sample files.

export const bytes = (...parts: (number[] | Uint8Array | string)[]): Uint8Array => {
  const all = parts.map((p) => (typeof p === "string" ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : Uint8Array.from(p)));
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
export const u16 = (n: number, le = false): number[] => (le ? [n & 255, (n >> 8) & 255] : [(n >> 8) & 255, n & 255]);
export const u32 = (n: number, le = false): number[] => (le ? [...u16(n & 0xffff, true), ...u16(n >>> 16, true)] : [...u16(n >>> 16), ...u16(n & 0xffff)]);

type Value = { ascii: string } | { short: number[] } | { long: number[] } | { ratio: [number, number][] } | { ifd: Tags } | { raw: Uint8Array };
export type Tags = Record<number, Value>;

/** A TIFF block, either byte order, with nested directories. */
export function tiff(tags: Tags, le = false): Uint8Array {
  const chunks: Uint8Array[] = [];
  let end = 0;
  const write = (dir: Tags, at: number): void => {
    const keys = Object.keys(dir).map(Number).sort((a, b) => a - b);
    let extra = at + 2 + keys.length * 12 + 4;
    end = Math.max(end, extra);
    const rows: number[] = [];
    for (const k of keys) {
      const v = dir[k]!;
      if ("ifd" in v) {
        const where = end + (end % 2);
        end = where;
        write(v.ifd, where);
        rows.push(...u16(k, le), ...u16(4, le), ...u32(1, le), ...u32(where, le));
        continue;
      }
      const [type, count, data] =
        "ascii" in v ? [2, v.ascii.length + 1, bytes(v.ascii, [0])]
        : "short" in v ? [3, v.short.length, bytes(v.short.flatMap((n) => u16(n, le)))]
        : "long" in v ? [4, v.long.length, bytes(v.long.flatMap((n) => u32(n, le)))]
        : "ratio" in v ? [5, v.ratio.length, bytes(v.ratio.flatMap(([a, b]) => [...u32(a, le), ...u32(b, le)]))]
        : [7, v.raw.length, v.raw];
      rows.push(...u16(k, le), ...u16(type as number, le), ...u32(count as number, le));
      if ((data as Uint8Array).length <= 4) rows.push(...bytes(data as Uint8Array, new Uint8Array(4 - (data as Uint8Array).length)));
      else {
        extra = end + (end % 2);
        rows.push(...u32(extra, le));
        chunks.push(place(extra, data as Uint8Array));
        end = extra + (data as Uint8Array).length;
      }
    }
    chunks.push(place(at, bytes(u16(keys.length, le), rows, u32(0, le))));
  };
  const placed: { at: number; data: Uint8Array }[] = [];
  function place(at: number, data: Uint8Array): Uint8Array {
    placed.push({ at, data });
    return data;
  }
  write(tags, 8);
  const out = new Uint8Array(end);
  out.set(bytes(le ? "II" : "MM", u16(42, le), u32(8, le)));
  for (const p of placed) out.set(p.data, p.at);
  return out;
}

export const segment = (marker: number, ...body: (number[] | Uint8Array | string)[]): Uint8Array => {
  const b = bytes(...body);
  return bytes([0xff, marker], u16(b.length + 2), b);
};
export const sof = (width: number, height: number, marker = 0xc0): Uint8Array => segment(marker, [8], u16(height), u16(width), [3]);
export const jpeg = (...segments: Uint8Array[]): Uint8Array => bytes([0xff, 0xd8], ...segments, [0xff, 0xda, 0, 2], new Uint8Array(120).fill(7), [0xff, 0xd9]);
export const exifSegment = (tags: Tags, le = false): Uint8Array => segment(0xe1, "Exif\0\0", tiff(tags, le));
export const xmpSegment = (xml: string): Uint8Array => segment(0xe1, "http://ns.adobe.com/xap/1.0/\0", new TextEncoder().encode(xml));

export const box = (type: string, ...body: (number[] | Uint8Array | string)[]): Uint8Array => {
  const b = bytes(...body);
  return bytes(u32(b.length + 8), type, b);
};
const EPOCH = 2_082_844_800;
/** A small MP4: one video track, and what the caller puts in `moov`. */
export function movie(o: { created?: number; seconds?: number; extra?: Uint8Array[]; before?: Uint8Array[]; brand?: string; codec?: string } = {}): Uint8Array {
  const created = o.created === undefined ? 0 : o.created / 1000 + EPOCH;
  const mvhd = box("mvhd", u32(0), u32(created), u32(created), u32(1000), u32((o.seconds ?? 2) * 1000), new Uint8Array(80));
  const matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap((n) => u32(n));
  const trak = box("trak", box("tkhd", u32(0), new Uint8Array(36), matrix, u32(640 << 16), u32(480 << 16)), box("mdia", box("mdhd", u32(0), u32(0), u32(0), u32(1000), u32(2000), u32(0)), box("hdlr", u32(0), u32(0), "vide", new Uint8Array(13)), box("minf", box("stbl", box("stsd", u32(0), u32(1), box(o.codec ?? "avc1", new Uint8Array(8))), box("stts", u32(0), u32(1), u32(60), u32(33))))));
  return bytes(box("ftyp", o.brand ?? "isom", u32(0)), ...(o.before ?? []), box("moov", mvhd, trak, ...(o.extra ?? [])));
}
