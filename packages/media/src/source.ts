// Where the parsers read from: a file they can ask for by range. Metadata sits
// in a few small places of a file that can be gigabytes long, so nothing here
// ever needs the whole of it.

export interface ByteSource {
  readonly size: number;
  /** The bytes at `offset`; fewer than `length` at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** The file asks for more reading than a file of its kind should need. */
export class ReadBudgetError extends Error {
  constructor() {
    super("media: read budget spent");
    this.name = "ReadBudgetError";
  }
}

export function bytesSource(bytes: Uint8Array): ByteSource {
  return { size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) };
}

const WINDOW = 128 * 1024;
const KEEP = 24;

/**
 * A source over slow reads (a storage provider): what is read is rounded up to
 * whole windows and kept, so walking a file's structure costs a few requests,
 * not one per box. `budget` bounds what a hostile file can make us fetch.
 */
export function rangedSource(size: number, fetchRange: (offset: number, length: number) => Promise<Uint8Array>, budget = 16 * 1024 * 1024): ByteSource {
  const windows = new Map<number, Uint8Array>();
  let left = budget;
  const load = async (first: number, last: number) => {
    const offset = first * WINDOW;
    const length = Math.min(size, (last + 1) * WINDOW) - offset;
    if (length > left) throw new ReadBudgetError();
    left -= length;
    const got = await fetchRange(offset, length);
    for (let w = first; w <= last; w++) windows.set(w, got.subarray((w - first) * WINDOW, (w - first + 1) * WINDOW));
  };
  return {
    size,
    async read(offset, length) {
      const end = Math.min(size, offset + length);
      if (offset < 0 || offset >= end) return new Uint8Array(0);
      const first = Math.floor(offset / WINDOW);
      const last = Math.floor((end - 1) / WINDOW);
      let missing = first;
      while (missing <= last && windows.has(missing)) missing++;
      if (missing <= last) await load(missing, last);
      const out = new Uint8Array(end - offset);
      let at = 0;
      for (let w = first; w <= last; w++) {
        const from = w === first ? offset - first * WINDOW : 0;
        const part = windows.get(w)!.subarray(from, from + out.length - at);
        out.set(part, at);
        at += part.length;
      }
      for (const w of windows.keys()) {
        if (windows.size <= KEEP) break;
        if (w !== 0) windows.delete(w); // the head is read again and again
      }
      return out;
    },
  };
}

export const ascii = (b: Uint8Array, from = 0, to = b.length): string => String.fromCharCode(...b.subarray(from, to));
export const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
export const utf8 = (b: Uint8Array): string => new TextDecoder("utf-8").decode(b);
/** Text up to its first NUL, trimmed. */
export function cString(b: Uint8Array): string {
  const nul = b.indexOf(0);
  return utf8(nul < 0 ? b : b.subarray(0, nul)).trim();
}
