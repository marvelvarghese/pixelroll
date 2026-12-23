import { crc32, deflateRawSync } from "node:zlib";

// ZIPs as Google Takeout writes them, and ones nobody should.

export interface Put {
  name: string;
  body: Uint8Array | string;
  /** Kept as it is. */
  stored?: boolean;
  /** What the list says instead of the truth. */
  lie?: { size?: number; packed?: number; at?: number; crc?: number; method?: number; flags?: number };
}

const n = (...v: [number, 2 | 4 | 8][]): Buffer => Buffer.concat(v.map(([x, size]) => {
  const b = Buffer.alloc(size);
  if (size === 8) b.writeBigUInt64LE(BigInt(x));
  else b.writeUIntLE(x, 0, size);
  return b;
}));
const F32 = 0xffffffff;

/** `zip64`: every number that may be is in a ZIP64 field, as in an archive over 4 GB. */
export function zipOf(files: Put[], opts: { zip64?: boolean; comment?: string } = {}): Uint8Array {
  const out: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const f of files) {
    const body = Buffer.from(f.body as Uint8Array);
    const data = f.stored ? body : deflateRawSync(body);
    const name = Buffer.from(f.name);
    const say = { size: body.length, packed: data.length, at, crc: crc32(body), method: f.stored ? 0 : 8, flags: 0x800, ...f.lie };
    // The local header has an extra field that the list does not.
    const extra = n([0x5455, 2], [5, 2], [1, 2], [0, 2], [0, 2]).subarray(0, 9);
    const local = Buffer.concat([n([0x04034b50, 4], [45, 2], [say.flags, 2], [say.method, 2], [0, 4], [say.crc, 4], [say.packed, 4], [say.size, 4], [name.length, 2], [extra.length, 2]), name, extra, data]);
    const big = opts.zip64 ? n([1, 2], [24, 2], [say.size, 8], [say.packed, 8], [say.at, 8]) : Buffer.alloc(0);
    const num = (x: number) => (opts.zip64 ? F32 : x);
    list.push(Buffer.concat([n([0x02014b50, 4], [45, 2], [45, 2], [say.flags, 2], [say.method, 2], [0, 4], [say.crc, 4], [num(say.packed), 4], [num(say.size), 4], [name.length, 2], [big.length, 2], [0, 2], [0, 2], [0, 2], [0, 4], [num(say.at), 4]), name, big]));
    out.push(local);
    at += local.length;
  }
  const dir = Buffer.concat(list);
  const comment = Buffer.from(opts.comment ?? "");
  const end64 = opts.zip64 ? Buffer.concat([n([0x06064b50, 4], [44, 8], [45, 2], [45, 2], [0, 4], [0, 4], [files.length, 8], [files.length, 8], [dir.length, 8], [at, 8]), n([0x07064b50, 4], [0, 4], [at + dir.length, 8], [1, 4])]) : Buffer.alloc(0);
  const count = opts.zip64 ? 0xffff : files.length;
  return new Uint8Array(Buffer.concat([...out, dir, end64, n([0x06054b50, 4], [0, 4], [count, 2], [count, 2], [opts.zip64 ? F32 : dir.length, 4], [opts.zip64 ? F32 : at, 4], [comment.length, 2]), comment]));
}

/** A sidecar as Google writes one. */
export const side = (over: Record<string, unknown> = {}, taken: number | string = Date.UTC(2019, 2, 2, 8)): string =>
  JSON.stringify({ title: "x.jpg", description: "", imageViews: "1", photoTakenTime: { timestamp: String(typeof taken === "number" ? taken / 1000 : taken), formatted: "…" }, geoData: { latitude: 0, longitude: 0, altitude: 0 }, url: "https://photos.google.com/photo/x", ...over });
