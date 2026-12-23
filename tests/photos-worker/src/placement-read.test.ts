import { data, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";
import type { StoragePool } from "@saas/contracts/placement";

afterEach(restoreGlobals);

/** A photo on three connections, and which of them was asked for it. */
async function three() {
  const w = await placementWorld();
  const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup"), await w.bucket("c", "backup")];
  const id = await w.photo();
  const asked: string[] = [];
  const slow = new Set<string>();
  w.hook.before = async (host, method) => {
    if (method !== "GET") return;
    asked.push(host.replace(".test", ""));
    if (slow.has(host)) await new Promise((r) => setTimeout(r, 1_500));
  };
  const read = async (headers: Record<string, string> = {}) => {
    asked.length = 0;
    const res = await w.photos(`/assets/${id}/original`, { headers });
    return [await res.text(), cons.find((c) => c.id === res.headers.get("x-pixelroll-replica"))?.label];
  };
  return { ...w, cons, id, asked, slow, read };
}

describe("reading a photo that has several copies", () => {
  it("asks one of them", async () => {
    const w = await three();
    const [text, from] = await w.read();
    expect([text, w.asked]).toEqual(["photo number 1", [from]]);
    expect((await w.read({ range: "bytes=0-4" }))[0]).toBe("photo");
    expect(w.asked).toHaveLength(1);
  });

  it("asks another when the first is slow, and that one first from then on", async () => {
    const w = await three();
    const [, first] = await w.read();
    w.slow.add(`${first}.test`);
    const began = Date.now();
    const [text, from] = await w.read();
    expect([text, Date.now() - began < 1_400]).toEqual(["photo number 1", true]);
    expect(from).not.toBe(first);
    expect(w.asked).toEqual([first, from]);
    await new Promise((r) => setTimeout(r, 1_600));
    await w.read();
    expect(w.asked).not.toContain(first);
  });

  it("asks the others when one is down, or has lost it", async () => {
    const w = await three();
    const [, first] = await w.read();
    w.buckets.get(`${first}.test`)!.down = true;
    const [text, second] = await w.read();
    expect(text).toBe("photo number 1");
    w.buckets.get(`${second}.test`)!.objects.clear();
    expect((await w.read())[0]).toBe("photo number 1");
    for (const b of w.buckets.values()) b.down = true;
    expect((await w.photos(`/assets/${w.id}/original`)).status).toBe(404);
  });

  it("from shards: goes round one that is slow", async () => {
    const w = await placementWorld();
    const cons = [await w.bucket("a", "primary"), await w.bucket("b", "primary"), await w.bucket("c", "primary")];
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
    await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] });
    const id = await w.photo();
    await w.settle();
    expect(await w.copies(id)).toEqual([]);
    const [first] = await w.rows<{ connection_id: string }>("SELECT connection_id FROM photos_shard WHERE shard_index = 0");
    const host = `${cons.find((c) => c.id === first!.connection_id)!.label}.test`;
    let done: (() => void) | undefined;
    const never = new Promise<void>((r) => (done = r));
    w.hook.before = async (h, method) => {
      if (h === host && method === "GET") await never;
    };
    expect(await (await w.photos(`/assets/${id}/original`)).text()).toBe("photo number 1");
    done!();
  });
});
