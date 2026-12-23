import { readHedged, type ByteRange, type ReadSource } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";

const FILE = sampleBytes(10_000, 5);
interface Behaviour {
  /** Milliseconds to its first byte. */
  after?: number;
  missing?: boolean;
  fails?: boolean;
  /** Breaks off after so many bytes: with an error, or as if that were all. */
  breaksAt?: number;
  quietly?: boolean;
  noLength?: boolean;
}
/** A copy that behaves so, and what was asked of it. */
function copy(id: string, b: Behaviour = {}): ReadSource & { asked: (ByteRange | undefined)[]; canceled: number } {
  const me = {
    id,
    asked: [] as (ByteRange | undefined)[],
    canceled: 0,
    get: async (range?: ByteRange) => {
      me.asked.push(range);
      await new Promise((r) => setTimeout(r, b.after ?? 0));
      if (b.fails) throw new Error(`${id} is down`);
      if (b.missing) return null;
      const bytes = FILE.slice(range?.offset ?? 0, range?.length === undefined ? undefined : range.offset + range.length);
      let at = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(out) {
            const stop = b.breaksAt ?? Infinity;
            if (at >= stop) return b.quietly ? out.close() : out.error(new TypeError("connection reset"));
            if (at >= bytes.byteLength) return out.close();
            out.enqueue(bytes.slice(at, Math.min(at + 700, stop)));
            at = Math.min(at + 700, stop);
          },
          cancel: () => void me.canceled++,
        },
        { highWaterMark: 0 },
      );
      return new Response(body, { headers: b.noLength ? {} : { "content-length": String(bytes.byteLength) } });
    },
  };
  return me;
}
const read = async (r: Promise<{ response: Response }>) => new Uint8Array(await (await r).response.arrayBuffer());

describe("a hedged read", () => {
  it("asks one copy when that one is well", async () => {
    const [a, b] = [copy("a", { after: 5 }), copy("b")];
    const r = await readHedged([a, b], { patienceMs: 40 });
    expect([r.id, await read(Promise.resolve(r))]).toEqual(["a", FILE]);
    await new Promise((x) => setTimeout(x, 60));
    expect([a.asked.length, b.asked.length]).toEqual([1, 0]);
  });

  it("asks the next when the first is slow, takes who answers first, and lets the other go", async () => {
    const [a, b] = [copy("a", { after: 120 }), copy("b", { after: 5 })];
    const seen: [string, boolean][] = [];
    const r = await readHedged([a, b], { patienceMs: 20, observe: (id, ms) => void seen.push([id, ms !== null]) });
    expect(r.id).toBe("b");
    expect(await read(Promise.resolve(r))).toEqual(FILE);
    await new Promise((x) => setTimeout(x, 150));
    expect([a.canceled, seen]).toEqual([1, [["b", true], ["a", true]]]);
    // The first may still win.
    expect((await readHedged([copy("a", { after: 40 }), copy("b", { after: 100 })], { patienceMs: 10 })).id).toBe("a");
  });

  it("goes to the next at once when one fails or has lost the file", async () => {
    const began = Date.now();
    const r = await readHedged([copy("a", { fails: true }), copy("b", { missing: true }), copy("c")], { patienceMs: 5_000 });
    expect([r.id, Date.now() - began < 1_000]).toEqual(["c", true]);
    expect(await read(Promise.resolve(r))).toEqual(FILE);
  });

  it("fails when none has it, or there is none", async () => {
    await expect(readHedged([copy("a", { fails: true }), copy("b", { missing: true })])).rejects.toThrow("a is down");
    await expect(readHedged([])).rejects.toThrow("no copy");
  });

  it.each([{ breaksAt: 1_500 }, { breaksAt: 1_500, quietly: true }, { breaksAt: 0 }, { breaksAt: 9_999, quietly: true }])("goes on from another copy where one broke off: %j", async (how) => {
    const [a, b] = [copy("a", how), copy("b")];
    expect(await read(readHedged([a, b]))).toEqual(FILE);
    expect(b.asked).toEqual([{ offset: how.breaksAt, length: 10_000 - how.breaksAt }]);
  });

  it("does so more than once, and inside a range", async () => {
    const all = [copy("a", { breaksAt: 100 }), copy("b", { breaksAt: 200, quietly: true }), copy("c", { fails: true }), copy("d")];
    expect(await read(readHedged(all, { range: { offset: 1_000, length: 5_000 } }))).toEqual(FILE.slice(1_000, 6_000));
    expect(all[3]!.asked).toEqual([{ offset: 1_300, length: 4_700 }]);
  });

  it("knows a file that ended early by its size when the source does not say how long it is", async () => {
    expect(await read(readHedged([copy("a", { breaksAt: 4_000, quietly: true, noLength: true }), copy("b")], { sizeBytes: 10_000 }))).toEqual(FILE);
  });

  it("takes a file that is shorter than was thought for what it is", async () => {
    expect(await read(readHedged([copy("a"), copy("b")], { range: { offset: 9_000, length: 5_000 } }))).toEqual(FILE.slice(9_000));
    expect(await read(readHedged([copy("a", { noLength: true }), copy("b", { noLength: true })], { range: { offset: 9_000, length: 5_000 } }))).toEqual(FILE.slice(9_000));
    // But not when one says there is more.
    await expect(read(readHedged([copy("a", { breaksAt: 10, quietly: true })]))).rejects.toThrow("ended early");
  });

  it("gives an error, not half a file, when no copy is left", async () => {
    await expect(read(readHedged([copy("a", { breaksAt: 10 }), copy("b", { breaksAt: 20 })]))).rejects.toThrow();
  });

  it("stops reading when the reader leaves", async () => {
    const a = copy("a");
    const r = await readHedged([a]);
    const reader = r.response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(a.canceled).toBe(1);
  });
});
