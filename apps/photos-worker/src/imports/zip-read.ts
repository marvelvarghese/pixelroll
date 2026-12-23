import type { ByteSource } from "@saas/media";
import { SourceError } from "./job.js";

// Reading a ZIP by range (PXM-4). An archive can be 50 GB and can lie about
// everything in it, so its list of files is read a piece at a time, every
// number is checked against the archive's real size, a name is only ever a
// name, and nothing is unpacked further than the size it was said to have.
// APPNOTE 6.3: §4.3.7 local header, §4.3.12 central directory, §4.3.14 ZIP64.

/** The archive is cut short, changed, or not what it says. */
export class DamagedError extends Error {
  constructor(what: string) {
    super(`zip: ${what}`);
    this.name = "DamagedError";
  }
}

export interface Entry {
  name: string;
  /** 0: as it is; 8: deflated. Others are not read. */
  method: number;
  crc: number;
  /** In the archive, and unpacked. */
  packed: number;
  size: number;
  /** Where its own header is. */
  at: number;
  encrypted: boolean;
}

export interface Directory {
  from: number;
  to: number;
}

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;
/** A comment can hide the end record this far from the end. */
const TAIL = 22 + MAX16;
const PIECE = 1024 * 1024;

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
function u64(v: DataView, at: number): number {
  const n = v.getUint32(at + 4, true) * 2 ** 32 + v.getUint32(at, true);
  if (!Number.isSafeInteger(n)) throw new DamagedError("a size no file has");
  return n;
}

/** Where the list of files is. */
export async function directoryOf(src: ByteSource): Promise<Directory> {
  const from = Math.max(0, src.size - TAIL);
  const tail = await src.read(from, src.size - from);
  const v = dv(tail);
  let at = tail.length - 22;
  // The last one that fits its comment: an archive kept inside this one has its own.
  while (at >= 0 && !(v.getUint32(at, true) === EOCD && at + 22 + v.getUint16(at + 20, true) === tail.length)) at--;
  if (at < 0) throw new DamagedError("no end");
  let size: number = v.getUint32(at + 12, true);
  let start: number = v.getUint32(at + 16, true);
  if (size === MAX32 || start === MAX32 || v.getUint16(at + 10, true) === MAX16) {
    const loc = await src.read(from + at - 20, 20);
    if (loc.length === 20 && dv(loc).getUint32(0, true) === LOCATOR) {
      const end = await src.read(u64(dv(loc), 8), 56);
      if (end.length < 56 || dv(end).getUint32(0, true) !== EOCD64) throw new DamagedError("no ZIP64 end");
      size = u64(dv(end), 40);
      start = u64(dv(end), 48);
    }
  }
  if (start + size > from + at) throw new DamagedError("its list of files is not in it");
  return { from: start, to: start + size };
}

/** The method of an entry whose place or sizes cannot be true: `unpack` refuses it. */
export const UNREADABLE = -1;

/** The files listed from `at`, about a megabyte of list at a time; `next` is null at the end. */
export async function entriesAt(src: ByteSource, dir: Directory, at: number): Promise<{ entries: Entry[]; next: number | null }> {
  const b = await src.read(at, Math.min(PIECE, dir.to - at));
  const v = dv(b);
  const entries: Entry[] = [];
  let i = 0;
  while (i + 46 <= b.length && at + i < dir.to) {
    if (v.getUint32(i, true) !== CENTRAL) throw new DamagedError("its list of files breaks off");
    const [name, extra, comment] = [v.getUint16(i + 28, true), v.getUint16(i + 30, true), v.getUint16(i + 32, true)];
    const end = i + 46 + name + extra + comment;
    if (end > b.length) break;
    let [packed, size, local] = [v.getUint32(i + 20, true), v.getUint32(i + 24, true), v.getUint32(i + 42, true)];
    // One entry that cannot be true is that file's end, not the archive's.
    let broken = false;
    // Numbers that do not fit are in an extra field, only those and in this order.
    for (let x = i + 46 + name; x + 4 <= i + 46 + name + extra; ) {
      const len = v.getUint16(x + 2, true);
      if (v.getUint16(x, true) === 1) {
        let y = x + 4;
        const take = (now: number) => {
          if (now !== MAX32) return now;
          y += 8;
          if (y > x + 4 + len || y > end) {
            broken = true;
            return now;
          }
          try {
            return u64(v, y - 8);
          } catch (err) {
            if (!(err instanceof DamagedError)) throw err;
            broken = true;
            return now;
          }
        };
        size = take(size);
        packed = take(packed);
        local = take(local);
      }
      x += 4 + len;
    }
    if (local + 30 + packed > dir.from) broken = true;
    entries.push({ name: new TextDecoder().decode(b.subarray(i + 46, i + 46 + name)), method: broken ? UNREADABLE : v.getUint16(i + 10, true), crc: v.getUint32(i + 16, true), packed, size, at: local, encrypted: (v.getUint16(i + 8, true) & 1) === 1 });
    i = end;
  }
  if (i === 0 && at < dir.to) throw new DamagedError("its list of files breaks off");
  return { entries, next: at + i < dir.to ? at + i : null };
}

type Bytes = ReadableStream<Uint8Array>;
/** The archive's bytes from `offset`, `length` of them or to its end. */
export type Range = (offset: number, length: number) => Promise<Bytes>;

/** Lets `skip` bytes go by, then passes on `most`; more or fewer than there should be is damage. */
export function cut(skip: number, most: number, exact: boolean): TransformStream<Uint8Array, Uint8Array> {
  let left = most;
  return new TransformStream({
    transform(c, ctl) {
      const at = Math.min(skip, c.byteLength);
      skip -= at;
      const rest = c.byteLength - at;
      if (exact && rest > left) return ctl.error(new DamagedError("a file is larger than it says"));
      const n = Math.min(rest, left);
      if (n > 0) ctl.enqueue(c.subarray(at, at + n));
      left -= n;
      if (left === 0 && !exact) ctl.terminate();
    },
    flush(ctl) {
      if (left > 0) ctl.error(new DamagedError("a file is smaller than it says"));
    },
  });
}

/**
 * What an entry says of itself, before any room is made for it. Deflate makes a
 * file that cannot be packed larger by five bytes in every 16 KB; more is a lie.
 */
function plausible(e: Entry): void {
  if (e.encrypted || (e.method !== 0 && e.method !== 8)) throw new DamagedError("packed in a way that is not read");
  if (e.method === 0 ? e.packed !== e.size : e.packed > e.size + Math.ceil(e.size / 1000) + 64) throw new DamagedError("a file has two sizes");
}

/** Room for a local header whose extra field is longer than the list's. */
const SLACK = 4096;

/**
 * A file's own bytes from `offset`. One that is deflated is unpacked from its
 * start each time, so it is better read to its end in one go.
 */
export async function unpack(read: Range, archiveSize: number, e: Entry, offset = 0, length = e.size - offset): Promise<Bytes> {
  plausible(e);
  const head = await collect(await read(e.at, 30), 30);
  const v = dv(head);
  if (head.length < 30 || v.getUint32(0, true) !== LOCAL) throw new DamagedError("a file is not where the list says");
  const data = e.at + 30 + v.getUint16(26, true) + v.getUint16(28, true);
  if (data + e.packed > archiveSize) throw new DamagedError("a file goes past the end");
  if (length <= 0) return new Blob([]).stream() as Bytes;
  if (e.method === 0) return (await read(data + offset, length)).pipeThrough(cut(0, length, true));
  const packed = (await read(data, e.packed)).pipeThrough(new DecompressionStream("deflate-raw") as unknown as TransformStream<Uint8Array, Uint8Array>);
  // Read to its end it must be as long as it says; a piece just stops.
  return packed.pipeThrough(cut(offset, length, offset + length === e.size));
}

/** A small file whole, checked against the sum the list has. Two requests' worth in one. */
export async function unpackSmall(read: Range, archiveSize: number, e: Entry, most: number, crc32: (b: Uint8Array) => number): Promise<Uint8Array> {
  plausible(e);
  if (e.size > most) throw new DamagedError("too large for this");
  const from = e.at;
  const raw = await collect(await read(from, Math.min(archiveSize - from, 30 + SLACK + e.packed)), 30 + SLACK + e.packed);
  const cached: Range = async (o, l) => {
    const [a, b] = [o - from, o - from + l];
    // A header longer than was allowed for.
    if (b > raw.length) return read(o, l);
    return new Blob([raw.slice(a, b)]).stream() as Bytes;
  };
  // All of it is here now: what goes wrong from here on is the file's own fault.
  const bytes = await collect(await unpack(cached, archiveSize, e), e.size, () => new DamagedError("it cannot be unpacked"));
  if (bytes.byteLength !== e.size || crc32(bytes) >>> 0 !== e.crc) throw new DamagedError("a file is not what its sum says");
  return bytes;
}

async function collect(s: Bytes, most: number, broken: () => Error = () => new SourceError("unavailable")): Promise<Uint8Array> {
  const out = new Uint8Array(most);
  let n = 0;
  try {
    for await (const c of s as unknown as AsyncIterable<Uint8Array>) {
      if (n + c.byteLength > most) throw new DamagedError("a file is larger than it says");
      out.set(c, n);
      n += c.byteLength;
    }
  } catch (err) {
    throw err instanceof DamagedError || err instanceof SourceError ? err : broken();
  }
  return out.subarray(0, n);
}
