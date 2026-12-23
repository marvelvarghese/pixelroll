// A ZIP archive written as it is read: nothing is held but the piece in hand
// (PXA-12). Photos and videos are compressed already, so files are stored as
// they are. Sizes and checksums follow each file, because they are not known
// before it has been read. Up to 4 GB and 65,535 files; callers stay below.

export interface ZipEntry {
  name: string;
  /** Local time, as a clock where the photo was taken showed it, in UTC's fields. */
  at: number;
  /** Null when the file cannot be read: it is left out, and listed in the archive. */
  open: () => Promise<ReadableStream<Uint8Array> | null>;
}

const TABLES = (() => {
  const t = Array.from({ length: 4 }, () => new Uint32Array(256));
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[0]![n] = c;
  }
  for (let n = 0; n < 256; n++) for (let i = 1; i < 4; i++) t[i]![n] = (t[i - 1]![n]! >>> 8) ^ t[0]![t[i - 1]![n]! & 255]!;
  return t as [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
})();

/** CRC-32, four bytes at a time. Start from 0; pass the last answer to go on. */
export function crc32(b: Uint8Array, from = 0): number {
  const [t0, t1, t2, t3] = TABLES;
  let c = ~from;
  let i = 0;
  for (const end = b.length - 3; i < end; i += 4) {
    c ^= b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24);
    c = t3[c & 255]! ^ t2[(c >>> 8) & 255]! ^ t1[(c >>> 16) & 255]! ^ t0[c >>> 24]!;
  }
  for (; i < b.length; i++) c = (c >>> 8) ^ t0[(c ^ b[i]!) & 255]!;
  return ~c >>> 0;
}

/** Little-endian fields: [value, bytes]… */
function pack(...fields: [number, 2 | 4][]): Uint8Array {
  const out = new DataView(new ArrayBuffer(fields.reduce((n, [, w]) => n + w, 0)));
  let at = 0;
  for (const [v, w] of fields) {
    if (w === 2) out.setUint16(at, v, true);
    else out.setUint32(at, v, true);
    at += w;
  }
  return new Uint8Array(out.buffer);
}

function dosTime(at: number): [number, number] {
  // The format counts from 1980 to 2107, in steps of two seconds.
  const d = new Date(Math.min(Math.max(at, Date.UTC(1980, 0)), Date.UTC(2107, 11, 31)));
  return [(d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate()];
}

/** Each name once: "a.jpg", "a (2).jpg". Upper and lower case count as one, for the disks that do. */
export function eachOnce(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let out = name;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = `${stem} (${n})${ext}`;
    used.add(out.toLowerCase());
    return out;
  });
}

/** Sizes follow the data (bit 3); names are UTF-8 (bit 11). */
const FLAGS = 0x0808;
const encoder = new TextEncoder();
export const MISSING_LIST = "Files that could not be read.txt";

async function* write(entries: ZipEntry[]): AsyncGenerator<Uint8Array> {
  const directory: Uint8Array[] = [];
  const missing: string[] = [];
  let offset = 0;
  const file = async function* (name: string, at: number, body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    const label = encoder.encode(name);
    const [time, date] = dosTime(at);
    const start = offset;
    const head = pack([0x04034b50, 4], [20, 2], [FLAGS, 2], [0, 2], [time, 2], [date, 2], [0, 4], [0, 4], [0, 4], [label.length, 2], [0, 2]);
    offset += head.length + label.length;
    yield head;
    yield label;
    let [crc, size] = [0, 0];
    for await (const chunk of body) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      yield chunk;
    }
    const tail = pack([0x08074b50, 4], [crc, 4], [size, 4], [size, 4]);
    offset += size + tail.length;
    yield tail;
    directory.push(pack([0x02014b50, 4], [20, 2], [20, 2], [FLAGS, 2], [0, 2], [time, 2], [date, 2], [crc, 4], [size, 4], [size, 4], [label.length, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 4], [start, 4]), label);
  };
  for (const e of entries) {
    const body = await e.open().catch(() => null);
    if (body) yield* file(e.name, e.at, chunks(body));
    else missing.push(e.name);
  }
  if (missing.length) yield* file(MISSING_LIST, Date.now(), (async function* () { yield encoder.encode(`${missing.join("\r\n")}\r\n`); })());
  const start = offset;
  for (const d of directory) {
    offset += d.length;
    yield d;
  }
  const n = directory.length / 2;
  yield pack([0x06054b50, 4], [0, 2], [0, 2], [n, 2], [n, 2], [offset - start, 4], [start, 4], [0, 2]);
}

async function* chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let whole = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        whole = true;
        return;
      }
      yield value;
    }
  } finally {
    // The person stopped the download: stop reading from their storage too.
    if (!whole) await reader.cancel().catch(() => undefined);
  }
}

export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const out = write(entries);
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      const { done, value } = await out.next();
      if (done) c.close();
      else c.enqueue(value);
    },
    async cancel() {
      await out.return(undefined);
    },
  });
}
