import { hasherFor } from "./hash.js";
import { combine, factorsFor } from "./reed-solomon.js";
import { partsOf } from "./stream.js";
import { AdapterError, type ByteRange, type StorageAdapter } from "./types.js";

// A file as k+m shards (PXP-12). Data shard i holds the bytes from i·S to
// (i+1)·S of the file, S being its size over k rounded up, with zeros after its
// end; so a part of the file is read from one or two shards, and a lost shard
// costs a read of k others for that part only.
//
// Each shard begins with a header that says what it is part of: with any k of
// them in one folder the file can be put together again without PixelRoll
// (join-shards.mjs, beside this folder).
//
//   0   8  "PXSHARD1"
//   8   1  k    9  1  m    10  1  index, from 0    11  1  0
//   12  8  size of the file, big-endian
//   20 32  SHA-256 of the file
//   52 44  0
//   96 32  SHA-256 of the 96 bytes before

export interface Coding {
  k: number;
  m: number;
  /** The file's. */
  sizeBytes: number;
  sha256: string;
}
export const SHARD_HEADER = 128;
const MAGIC = "PXSHARD1";
/** Shards are combined this much at a time. */
const STEP = 256 * 1024;

export const payloadBytes = (c: Pick<Coding, "k" | "sizeBytes">): number => Math.ceil(c.sizeBytes / c.k);
export const shardBytes = (c: Pick<Coding, "k" | "sizeBytes">): number => SHARD_HEADER + payloadBytes(c);

const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sum = (b: Uint8Array): Uint8Array => {
  const h = hasherFor("sha256");
  h.update(b);
  return fromHex(h.digest());
};

export function shardHeader(c: Coding, index: number): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(c.sha256)) throw new RangeError("the file's SHA-256 is not known");
  const out = new Uint8Array(SHARD_HEADER);
  out.set(new TextEncoder().encode(MAGIC));
  out.set([c.k, c.m, index], 8);
  new DataView(out.buffer).setBigUint64(12, BigInt(c.sizeBytes));
  out.set(fromHex(c.sha256), 20);
  out.set(sum(out.subarray(0, 96)), 96);
  return out;
}

/** What a shard says it is; null when it is none, or its header is damaged. */
export function readShardHeader(b: Uint8Array): (Coding & { index: number }) | null {
  if (b.byteLength < SHARD_HEADER || new TextDecoder().decode(b.subarray(0, 8)) !== MAGIC || toHex(sum(b.subarray(0, 96))) !== toHex(b.subarray(96, SHARD_HEADER))) return null;
  return { k: b[8]!, m: b[9]!, index: b[10]!, sizeBytes: Number(new DataView(b.buffer, b.byteOffset).getBigUint64(12)), sha256: toHex(b.subarray(20, 52)) };
}

/** Somewhere the payload of one shard can be read: a shard, or the part of a whole copy it is made of. */
export interface Piece {
  index: number;
  /** For whoever wants to know which one failed. */
  id: string;
  /** Bytes `from` to `to` of the payload. Fails, or ends early, when they are not to be had. */
  read(from: number, to: number): Promise<ReadableStream<Uint8Array>>;
}

type Reads = Pick<StorageAdapter, "provider" | "get">;
const bodyOf = async (a: Reads, path: string, range: ByteRange): Promise<ReadableStream<Uint8Array>> => {
  const res = await a.get(path, { range });
  if (!res?.body) throw new AdapterError(a.provider, 404, "the file is not there", { code: "not_found" });
  return res.body as ReadableStream<Uint8Array>;
};

export const shardPiece = (a: Reads, path: string, index: number, id: string): Piece => ({ index, id, read: (from, to) => bodyOf(a, path, { offset: SHARD_HEADER + from, length: to - from }) });

/** A whole copy, as the k data shards it would be cut into. */
export function wholePieces(a: Reads, path: string, c: Coding, id: string): Piece[] {
  const s = payloadBytes(c);
  return Array.from({ length: c.k }, (_, index) => ({
    index,
    id,
    read: async (from, to) => {
      const end = Math.max(from, Math.min(to, c.sizeBytes - index * s));
      const parts: (() => Promise<ReadableStream<Uint8Array>>)[] = [];
      if (end > from) parts.push(() => bodyOf(a, path, { offset: index * s + from, length: end - from }));
      if (to > end) parts.push(async () => zeros(to - end));
      return joined(parts);
    },
  }));
}

function zeros(n: number): ReadableStream<Uint8Array> {
  let left = n;
  return new ReadableStream({
    pull(out) {
      if (left === 0) return out.close();
      const size = Math.min(left, STEP);
      left -= size;
      out.enqueue(new Uint8Array(size));
    },
  });
}

/** One stream after another, each opened when it is its turn. */
function joined(parts: (() => Promise<ReadableStream<Uint8Array>>)[]): ReadableStream<Uint8Array> {
  return streamOf(
    (async function* () {
      for (const open of parts) for await (const chunk of chunksOf(await open())) yield chunk;
    })(),
  );
}

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let ended = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
    ended = true;
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function streamOf(chunks: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        const { done, value } = await chunks.next();
        if (done) out.close();
        else out.enqueue(value);
      },
      cancel: async () => void (await chunks.return(undefined)),
    },
    { highWaterMark: 0 },
  );
}

/** Fewer than k shards can be read. */
export class ShardsLost extends Error {
  constructor(readonly failed: string[]) {
    super("too few shards can be read to make the file");
    this.name = "ShardsLost";
  }
}

/**
 * Bytes `from` to `to` of one shard's payload: from the shard itself, or worked
 * out from k others. A piece that fails, at the start or half-way, is left out
 * (`bad`) and the rest goes on from there. What comes out is right only if what
 * went in was: whoever keeps it checks its SHA-256.
 */
export async function* shardPayload(c: Coding, pieces: readonly Piece[], want: number, from: number, to: number, bad: Set<Piece> = new Set()): AsyncGenerator<Uint8Array> {
  let at = from;
  while (at < to) {
    const good = pieces.filter((p) => !bad.has(p));
    const direct = good.find((p) => p.index === want);
    if (direct) {
      const chunks = readable(direct, at, to);
      for (;;) {
        const next = await chunks.next().catch(() => null);
        if (!next) {
          bad.add(direct);
          break;
        }
        if (next.done) return;
        at += next.value.byteLength;
        yield next.value;
      }
      continue;
    }
    const others = [...new Map([...good].reverse().map((p) => [p.index, p])).values()].sort((a, b) => a.index - b.index).slice(0, c.k);
    if (others.length < c.k) throw new ShardsLost([...bad].map((p) => p.id));
    const factors = factorsFor(c.k, c.m, others.map((p) => p.index), want);
    const readers = others.map((p) => stepsOf(readable(p, at, to)));
    try {
      while (at < to) {
        const step = await Promise.all(readers.map((r) => r.next().then((x) => (x.done ? null : x.value), () => null)));
        const failed = step.findIndex((x) => x === null);
        if (failed >= 0) {
          bad.add(others[failed]!);
          break;
        }
        const out = combine(factors, step as Uint8Array[]);
        at += out.byteLength;
        yield out;
      }
    } finally {
      await Promise.all(readers.map((r) => r.return(undefined).catch(() => undefined)));
    }
  }
}

/** A piece's bytes, and an error rather than an early or a late end. */
async function* readable(p: Piece, from: number, to: number): AsyncGenerator<Uint8Array> {
  let left = to - from;
  for await (const chunk of chunksOf(await p.read(from, to))) {
    left -= chunk.byteLength;
    if (left < 0) throw new RangeError("more bytes than were asked for");
    yield chunk;
  }
  if (left > 0) throw new RangeError("it ended early");
}

/** Cut alike for all, so that they can be combined. */
const stepsOf = (chunks: AsyncGenerator<Uint8Array>): AsyncGenerator<Uint8Array> => partsOf(streamOf(chunks), STEP);

/** A whole shard, header first, from whatever pieces there are. */
export async function* shardFile(c: Coding, pieces: readonly Piece[], index: number, bad?: Set<Piece>): AsyncGenerator<Uint8Array> {
  yield shardHeader(c, index);
  yield* shardPayload(c, pieces, index, 0, payloadBytes(c), bad);
}

/** The file, or part of it, from its shards. */
export async function* fileFromShards(c: Coding, pieces: readonly Piece[], range: { offset: number; length: number } = { offset: 0, length: c.sizeBytes }, bad: Set<Piece> = new Set()): AsyncGenerator<Uint8Array> {
  const s = payloadBytes(c);
  const end = Math.min(c.sizeBytes, range.offset + range.length);
  for (let at = range.offset; at < end; ) {
    const i = Math.floor(at / s);
    const stop = Math.min(end, (i + 1) * s);
    yield* shardPayload(c, pieces, i, at - i * s, stop - i * s, bad);
    at = stop;
  }
}

/**
 * Reads a whole copy and says what every shard made from it will hash to, once
 * it is certain that the copy is the file. Null when it is not. Read twice when
 * it does not fit in memory: once from end to end for its own SHA-256, and once
 * in k places at a time for the parity.
 */
export async function shardSums(a: Reads, path: string, c: Coding, inMemory = 24 * 1024 * 1024): Promise<string[] | null> {
  const s = payloadBytes(c);
  let source: Reads = a;
  if (c.sizeBytes <= inMemory) {
    const res = await a.get(path);
    if (!res) return null;
    const file = new Uint8Array(await res.arrayBuffer());
    source = { provider: a.provider, get: async (_path, o) => new Response(file.slice(o?.range?.offset ?? 0, o?.range?.length === undefined ? undefined : o.range.offset + o.range.length)) };
  }
  const started = () =>
    Array.from({ length: c.k + c.m }, (_, i) => {
      const h = hasherFor("sha256");
      h.update(shardHeader(c, i));
      return h;
    });
  // From end to end: is it the file? And what each data shard then is.
  const whole = hasherFor("sha256");
  const first = started();
  let read = 0;
  const res = await source.get(path);
  if (!res) return null;
  if (res.body) {
    for await (const chunk of chunksOf(res.body as ReadableStream<Uint8Array>)) {
      whole.update(chunk);
      for (let at = 0; at < chunk.byteLength; ) {
        const i = Math.floor((read + at) / s);
        const n = Math.min(chunk.byteLength - at, (i + 1) * s - read - at);
        first[i]?.update(chunk.subarray(at, at + n));
        at += n;
      }
      read += chunk.byteLength;
    }
  }
  if (read !== c.sizeBytes || whole.digest() !== c.sha256) return null;
  for (let i = 0; i < c.k; i++) for (let left = s - Math.max(0, Math.min(s, c.sizeBytes - i * s)); left > 0; left -= STEP) first[i]!.update(new Uint8Array(Math.min(left, STEP)));

  // In k places at a time: what the parity is.
  const second = started();
  const data = Array.from({ length: c.k }, (_, i) => i);
  const factors = Array.from({ length: c.m }, (_, r) => factorsFor(c.k, c.m, data, c.k + r));
  const readers = wholePieces(source, path, c, "whole").map((p) => stepsOf(readable(p, 0, s)));
  try {
    for (let at = 0; at < s; ) {
      const step = await Promise.all(readers.map(async (r) => (await r.next()).value as Uint8Array));
      step.forEach((x, i) => second[i]!.update(x));
      factors.forEach((f, r) => second[c.k + r]!.update(combine(f, step)));
      at += step[0]!.byteLength;
    }
  } finally {
    await Promise.all(readers.map((r) => r.return(undefined).catch(() => undefined)));
  }
  const sums = second.map((h) => h.digest());
  // The parity is of the bytes that were read the second time: they have to be the same.
  return data.every((i) => first[i]!.digest() === sums[i]) ? sums : null;
}
