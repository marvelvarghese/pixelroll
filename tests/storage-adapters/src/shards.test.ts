import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdapterError, combine, factorsFor, fileFromShards, gfInv, gfMul, payloadBytes, readShardHeader, S3Adapter, SHARD_HEADER, shardBytes, shardFile, shardPayload, shardPiece, shardSums, ShardsLost, streamOf, wholePieces, type Coding, type Piece } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeS3 } from "./fakes/s3";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const collect = async (chunks: AsyncGenerator<Uint8Array>) => {
  const out: Uint8Array[] = [];
  for await (const c of chunks) out.push(c);
  return new Uint8Array(Buffer.concat(out));
};
const s3 = () => {
  const f = fakeS3({ bucket: "b", accessKeyId: "AK" });
  return { f, a: new S3Adapter({ endpoint: "https://s3.test", region: "auto", bucket: "b", accessKeyId: "AK", secretAccessKey: "s" }, f.fetchFn) };
};
/** Every way to choose n of these. */
function* choose(all: number[], n: number): Generator<number[]> {
  if (n === 0) return yield [];
  for (let i = 0; i <= all.length - n; i++) for (const rest of choose(all.slice(i + 1), n - 1)) yield [all[i]!, ...rest];
}

describe("the arithmetic", () => {
  it("is GF(2⁸) with 0x11d: worked examples, inverses, and the laws of a field", () => {
    // 2·128 leaves the field and is brought back by 0x11d.
    expect([gfMul(2, 128), gfMul(0x80, 0x80), gfMul(3, 7), gfMul(0, 5)]).toEqual([0x1d, 0x13, 9, 0]);
    for (let a = 1; a < 256; a++) {
      expect(gfMul(a, gfInv(a))).toBe(1);
      expect(gfMul(a, 1)).toBe(a);
      for (const [b, c] of [[7, 99], [a ^ 0x5a, 200]] as const) expect(gfMul(a, b ^ c)).toBe(gfMul(a, b) ^ gfMul(a, c));
    }
    // By long multiplication, for every pair.
    const slow = (a: number, b: number) => {
      let r = 0;
      for (let i = 0; i < 8; i++) if ((b >> i) & 1) r ^= a << i;
      for (let i = 14; i >= 8; i--) if ((r >> i) & 1) r ^= 0x11d << (i - 8);
      return r;
    };
    for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) if (gfMul(a, b) !== slow(a, b)) throw new Error(`${a}·${b}`);
  });

  it.each([[1, 1], [2, 1], [3, 2], [4, 2], [5, 3], [6, 4]])("%i+%i: any k shards make every other one", (k, m) => {
    const data = Array.from({ length: k }, (_, i) => sampleBytes(50, i + 1));
    const all = [...data, ...Array.from({ length: m }, (_, r) => combine(factorsFor(k, m, data.map((__, i) => i), k + r), data))];
    let ways = 0;
    for (const have of choose(all.map((_, i) => i), k)) {
      for (const want of all.keys()) expect(combine(factorsFor(k, m, have, want), have.map((i) => all[i]!))).toEqual(all[want]);
      ways++;
    }
    expect(ways).toBeGreaterThan(1);
  });

  it("refuses what cannot work", () => {
    expect(() => factorsFor(2, 1, [0, 0], 2)).toThrow(RangeError);
    expect(() => factorsFor(2, 1, [0], 2)).toThrow(RangeError);
    expect(() => factorsFor(2, 1, [0, 3], 2)).toThrow(RangeError);
    expect(() => gfInv(0)).toThrow(RangeError);
  });
});

const coding = (file: Uint8Array, k = 4, m = 2): Coding => ({ k, m, sizeBytes: file.byteLength, sha256: sha(file) });

/** A file cut into its shards on one bucket, from a whole copy there. */
async function cut(size: number, k = 4, m = 2) {
  const { f, a } = s3();
  const file = sampleBytes(size, 3);
  const c = coding(file, k, m);
  await a.put("whole", file, "image/jpeg");
  for (let i = 0; i < k + m; i++) await a.put(`shard-${i}`, await collect(shardFile(c, wholePieces(a, "whole", c, "whole"), i)), "application/octet-stream");
  await a.delete("whole");
  const pieces = (without: number[] = []): Piece[] => Array.from({ length: k + m }, (_, i) => i).filter((i) => !without.includes(i)).map((i) => shardPiece(a, `shard-${i}`, i, `s${i}`));
  return { f, a, file, c, pieces };
}

describe("a file as shards", () => {
  it.each([1, 3, 4, 5, 1000, 256 * 1024 * 4, 256 * 1024 * 4 + 1, 1_300_001])("of %i bytes comes back from any four of six", async (size) => {
    const { f, file, c, pieces } = await cut(size);
    expect([...f.objects.values()].map((o) => o.body.byteLength)).toEqual(Array(6).fill(shardBytes(c)));
    const losses = size > 100_000 ? [[], [0, 1], [4, 5], [3, 5]] : [...choose([0, 1, 2, 3, 4, 5], 2)];
    for (const without of losses) expect(sha(await collect(fileFromShards(c, pieces(without))))).toBe(c.sha256);
    expect(file.byteLength).toBe(size);
  });

  it("says what it is in each shard's header, so that nothing else is needed to join them", async () => {
    const { f, c } = await cut(1000);
    for (let i = 0; i < 6; i++) expect(readShardHeader(f.objects.get(`shard-${i}`)!.body)).toEqual({ ...c, index: i });
    const b = f.objects.get("shard-0")!.body.slice();
    b[13]! ^= 1;
    expect([readShardHeader(b), readShardHeader(new Uint8Array(500)), readShardHeader(new Uint8Array(3))]).toEqual([null, null, null]);
  });

  it("knows beforehand what every shard hashes to, small in memory and large in two readings", async () => {
    const { f, a, file, c } = await cut(1_300_001);
    await a.put("whole", file, "image/jpeg");
    const want = Array.from({ length: 6 }, (_, i) => sha(f.objects.get(`shard-${i}`)!.body));
    expect(await shardSums(a, "whole", c)).toEqual(want);
    expect(await shardSums(a, "whole", c, 0)).toEqual(want);
    for (const size of [1, 2, 5]) {
      const small = sampleBytes(size, 9);
      await a.put("small", small, "image/jpeg");
      expect(await shardSums(a, "small", coding(small), 0)).toEqual(await shardSums(a, "small", coding(small)));
    }
    // A copy that is not the file, or that is another file the second time, makes no shards.
    expect(await shardSums(a, "whole", { ...c, sha256: sha(new Uint8Array(1)) })).toBeNull();
    expect(await shardSums(a, "none", c)).toBeNull();
    let n = 0;
    const lying = { provider: "x", get: async (p: string, o?: { range?: { offset: number; length?: number } }) => {
      if (o?.range && ++n === 2) f.objects.get("whole")!.body[400_000]! ^= 1;
      return a.get(p, o);
    } };
    expect(await shardSums(lying, "whole", c, 0)).toBeNull();
  });

  it("reads a part of it, wherever that begins and ends, with shards missing", async () => {
    const { file, c, pieces } = await cut(10_001);
    const s = payloadBytes(c);
    for (const without of [[], [0, 2], [1, 5]]) {
      for (const [offset, length] of [[0, 1], [s - 1, 2], [s, s], [17, 3 * s], [10_000, 1], [9_990, 500], [0, 10_001]] as const) expect(await collect(fileFromShards(c, pieces(without), { offset, length }))).toEqual(file.slice(offset, offset + length));
    }
  });

  it("reads only what it needs when nothing is wrong", async () => {
    const { f, c, pieces } = await cut(1_000_000);
    f.requests.length = 0;
    await collect(fileFromShards(c, pieces(), { offset: 10, length: 100 }));
    expect(f.requests.filter((r) => r.method === "GET")).toHaveLength(1);
  });

  it("goes round a shard that fails at the start, breaks off half-way, or sends too much", async () => {
    const { file, c, pieces } = await cut(3_000_001);
    const breaking = (p: Piece, how: "refuse" | "short" | "error" | "long"): Piece => ({
      ...p,
      read: async (from, to) => {
        if (how === "refuse") throw new AdapterError("x", 503, "down");
        const whole = new Uint8Array(await new Response(await p.read(from, to)).arrayBuffer());
        return streamOf(
          (async function* () {
            yield whole.subarray(0, Math.floor(whole.byteLength / 2));
            if (how === "short") return;
            if (how === "error") throw new TypeError("reset");
            yield whole;
          })(),
        );
      },
    });
    for (const how of ["refuse", "short", "error", "long"] as const) {
      const all = pieces();
      all[1] = breaking(all[1]!, how);
      const bad = new Set<Piece>();
      const got = await collect(fileFromShards(c, all, undefined, bad));
      expect([how, got.byteLength, [...bad].map((p) => p.id), sha(got)]).toEqual([how, file.byteLength, ["s1"], c.sha256]);
      // And when it is one of those the lost one is worked out from.
      const four = pieces([0]);
      four[0] = breaking(four[0]!, how);
      expect(sha(await collect(fileFromShards(c, four)))).toBe(c.sha256);
    }
  });

  it("says so when too few are left", async () => {
    const { c, pieces } = await cut(1000);
    await expect(collect(fileFromShards(c, pieces([0, 1, 2])))).rejects.toBeInstanceOf(ShardsLost);
    await expect(collect(shardFile(c, pieces([0, 1, 2]), 2))).rejects.toBeInstanceOf(ShardsLost);
  });

  it("makes a lost shard again, byte for byte, from the others", async () => {
    const { f, c, pieces } = await cut(777_777, 5, 3);
    for (let i = 0; i < 8; i++) expect(sha(await collect(shardFile(c, pieces([i, (i + 1) % 8, (i + 3) % 8]), i)))).toBe(sha(f.objects.get(`shard-${i}`)!.body));
  });

  it("stops reading when whoever asked goes away", async () => {
    let open = 0;
    const c = { k: 2, m: 1, sizeBytes: 4_000_000, sha256: "0".repeat(64) };
    const pieces = [1, 2].map((index): Piece => ({ index, id: String(index), read: async () => (open++, new ReadableStream<Uint8Array>({ pull: (o) => o.enqueue(new Uint8Array(1000)), cancel: () => void open-- })) }));
    const got = shardPayload(c, pieces, 0, 0, 2_000_000);
    await got.next();
    await got.return(undefined);
    expect(open).toBe(0);
  });

  it("an empty file has shards too", async () => {
    const { f, c, pieces } = await cut(0);
    expect(f.objects.get("shard-5")!.body.byteLength).toBe(SHARD_HEADER);
    expect((await collect(fileFromShards(c, pieces([0, 1])))).byteLength).toBe(0);
  });

  it("can be joined by a person with the script, which shares no code with any of this", async () => {
    const { f, file, c } = await cut(50_003);
    const dir = mkdtempSync(join(tmpdir(), "shards-"));
    const run = (...without: number[]) => {
      const from = mkdtempSync(join(dir, "in-"));
      for (let i = 0; i < 6; i++) if (!without.includes(i)) writeFileSync(join(from, `Beach-${i}.jpg`), f.objects.get(`shard-${i}`)!.body);
      const out = join(from, "..", `out-${without.join("-")}.jpg`);
      const r = spawnSync(process.execPath, [join(process.cwd(), "../../packages/storage-adapters/join-shards.mjs"), from, out], { encoding: "utf8" });
      return { r, out };
    };
    try {
      for (const without of [[], [0, 1], [2, 5], [4, 5], [1, 3]]) {
        const { r, out } = run(...without);
        expect([r.status, r.stderr]).toEqual([0, ""]);
        expect(sha(readFileSync(out))).toBe(sha(file));
      }
      expect(run(0, 1, 2).r.stderr).toContain("needs 4 of them; there are 3");
      f.objects.get("shard-3")!.body[200]! ^= 1;
      expect(run(4, 5).r.status).toBe(1);
      expect(c.k).toBe(4);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
