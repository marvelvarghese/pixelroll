import { cString, view, type ByteSource } from "./source.js";

// TIFF: the structure under EXIF, DNG and most RAW formats. Values are read
// only when asked for, so a RAW's megabytes of maker notes cost nothing.

const SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
const MAX_VALUE = 1024 * 1024;

export interface Entry {
  type: number;
  count: number;
  /** Where the value is, from the start of the file. */
  at: number;
  bytes: number;
}

export class Ifd {
  constructor(
    private readonly tiff: Tiff,
    readonly entries: Map<number, Entry>,
    /** Offset of the next IFD in the chain, 0 at the end. */
    readonly next: number,
  ) {}

  has(tag: number): boolean {
    return this.entries.has(tag);
  }

  async raw(tag: number, max = MAX_VALUE): Promise<Uint8Array | null> {
    const e = this.entries.get(tag);
    if (!e || e.bytes > max) return null;
    const b = await this.tiff.src.read(e.at, e.bytes);
    return b.length === e.bytes ? b : null;
  }

  async text(tag: number): Promise<string | undefined> {
    const e = this.entries.get(tag);
    if (e?.type !== 2 && e?.type !== 7 && e?.type !== 1) return undefined;
    const b = await this.raw(tag, 64 * 1024);
    return b ? cString(b) || undefined : undefined;
  }

  /** Numbers of any TIFF type; a rational is divided out. */
  async numbers(tag: number, max = 4096): Promise<number[]> {
    const e = this.entries.get(tag);
    const b = e && e.count <= max ? await this.raw(tag) : null;
    if (!e || !b) return [];
    const v = view(b);
    const le = this.tiff.le;
    const size = SIZE[e.type]!;
    return Array.from({ length: e.count }, (_, i) => {
      const o = i * size;
      switch (e.type) {
        case 3: return v.getUint16(o, le);
        case 4: case 13: return v.getUint32(o, le);
        case 5: return v.getUint32(o, le) / v.getUint32(o + 4, le);
        case 6: return v.getInt8(o);
        case 8: return v.getInt16(o, le);
        case 9: return v.getInt32(o, le);
        case 10: return v.getInt32(o, le) / v.getInt32(o + 4, le);
        case 11: return v.getFloat32(o, le);
        case 12: return v.getFloat64(o, le);
        default: return v.getUint8(o);
      }
    });
  }

  async number(tag: number): Promise<number | undefined> {
    const n = (await this.numbers(tag))[0];
    return n !== undefined && Number.isFinite(n) ? n : undefined;
  }

  /** A rational's two halves, for exposure times. */
  async rational(tag: number): Promise<[number, number] | undefined> {
    const e = this.entries.get(tag);
    if (e?.type !== 5) return undefined;
    const b = await this.raw(tag);
    return b ? [view(b).getUint32(0, this.tiff.le), view(b).getUint32(4, this.tiff.le)] : undefined;
  }
}

export class Tiff {
  private readonly seen = new Set<number>();

  private constructor(
    readonly src: ByteSource,
    /** Offsets inside the block count from here. */
    readonly base: number,
    readonly le: boolean,
    readonly first: number,
  ) {}

  /** Null when there is no TIFF header at `base`. RAW formats change the magic number, not the layout. */
  static async open(src: ByteSource, base = 0): Promise<Tiff | null> {
    const h = await src.read(base, 8);
    if (h.length < 8) return null;
    const le = h[0] === 0x49 && h[1] === 0x49;
    if (!le && !(h[0] === 0x4d && h[1] === 0x4d)) return null;
    const magic = view(h).getUint16(2, le);
    // 42; Olympus "RO" and "RS"; Panasonic 0x55.
    if (![42, 0x4f52, 0x5352, 0x55].includes(magic)) return null;
    return new Tiff(src, base, le, view(h).getUint32(4, le));
  }

  /** A block with no header of its own, such as a maker note. */
  static at(src: ByteSource, base: number, le: boolean, first: number): Tiff {
    return new Tiff(src, base, le, first);
  }

  /** Null for an offset outside the file, one already read (a loop), or nonsense. */
  async ifd(offset: number): Promise<Ifd | null> {
    const at = this.base + offset;
    if (offset <= 0 || at + 2 > this.src.size || this.seen.has(offset) || this.seen.size > 64) return null;
    this.seen.add(offset);
    const head = await this.src.read(at, 2);
    if (head.length < 2) return null;
    const n = view(head).getUint16(0, this.le);
    if (n === 0 || n > 2048) return null;
    const b = await this.src.read(at + 2, n * 12 + 4);
    const v = view(b);
    const entries = new Map<number, Entry>();
    for (let i = 0; i < n && (i + 1) * 12 <= b.length; i++) {
      const o = i * 12;
      const type = v.getUint16(o + 2, this.le);
      const count = v.getUint32(o + 4, this.le);
      const size = SIZE[type];
      if (!size) continue;
      const bytes = size * count;
      const valueAt = bytes <= 4 ? at + 2 + o + 8 : this.base + v.getUint32(o + 8, this.le);
      if (valueAt + bytes > this.src.size) continue;
      entries.set(v.getUint16(o, this.le), { type, count, at: valueAt, bytes });
    }
    return new Ifd(this, entries, b.length >= n * 12 + 4 ? v.getUint32(n * 12, this.le) : 0);
  }
}
