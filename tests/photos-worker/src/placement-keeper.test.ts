import type { StorageHealth } from "@saas/contracts/photos";
import type { StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { data, pass, restoreGlobals } from "./hub-world";
import { contextForTenant } from "@saas/photos-db";
import { layoutOf } from "@storage-hub-worker/placement";
import { removeCopy } from "@storage-hub-worker/removal";
import type { CopyRow } from "@storage-hub-worker/survey";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const HOUR = 3_600_000;
const conOf = (rows: { connection_id: string; state: string }[]) => rows.filter((r) => r.state === "ok").map((r) => r.connection_id).sort();

describe("a new backup", () => {
  it("gets a copy of every photo that is already there, thumbnails too, and health then counts one more", async () => {
    const w = await placementWorld();
    const r2 = await w.bucket("r2", "primary");
    const ids = [];
    for (let i = 0; i < 25; i++) ids.push(await w.photo());
    await w.run();
    await w.settle();
    const health = async () => data<StorageHealth>(await w.call("/storage/health"));
    expect(await health()).toMatchObject({ replicas: { underReplicated: 0, lastCopy: 0, lost: 0 } });
    const b2 = await w.bucket("b2", "backup");
    await w.settle();
    for (const id of ids) expect(conOf(await w.copies(id))).toEqual([r2.id, b2.id].sort());
    expect(w.originals("b2")).toHaveLength(25);
    expect(w.on("b2").length).toBe(w.on("r2").length);
    expect(await w.waiting()).toEqual([]);
    expect([...(await w.vouched()).values()].every((n) => n === 2)).toBe(true);
    expect(await health()).toMatchObject({ replicas: { underReplicated: 0, lastCopy: 0, lost: 0 } });
    // A photo is served from either.
    w.buckets.get("r2.test")!.down = true;
    expect(await (await w.photos(`/assets/${ids[0]}/original`)).text()).toBe("photo number 1");
  });

  it("does not touch photos that have what they need, and nothing moves when a primary is added", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    for (let i = 0; i < 5; i++) await w.photo();
    await w.bucket("nas", "primary");
    await w.settle();
    expect(w.on("nas")).toEqual([]);
  });

  it("whose role becomes spare gives its copies up, each after the others were asked", async () => {
    const w = await placementWorld();
    const [r2, b2] = [await w.bucket("r2", "primary"), await w.bucket("b2", "backup")];
    const ids = [await w.photo(), await w.photo(), await w.photo()];
    await w.run();
    // The one good copy left would be the damaged one.
    const [hurt] = await w.copies(ids[1]!).then((c) => c.filter((x) => x.connection_id === r2.id));
    w.buckets.get("r2.test")!.objects.get(hurt!.path)!.body = new TextEncoder().encode("photo numbeR 2");
    await w.patch(b2, { role: "spare" });
    await w.settle();
    expect(conOf(await w.copies(ids[0]!))).toEqual([r2.id]);
    // Damaged on r2: made good from b2 first; only then may b2's go.
    await w.settleFor(2);
    expect([...(await w.vouched()).values()]).toEqual([1, 1, 1]);
    expect(w.on("b2")).toEqual([]);
    expect(await w.waiting()).toEqual([]);
  });
});

describe("a second connection to one folder", () => {
  it("is refused, even under another address, because it would hold no second copy", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    w.buckets.set("alias.test", w.buckets.get("r2.test")!);
    await expect(w.bucket("alias", "backup")).rejects.toThrow(/409.*same_place/);
    expect(w.on("r2")).toEqual([]);
    expect(w.revoked).toHaveLength(1);
    // Another folder of the same bucket is another place, if not a safer one.
    await expect(w.bucket("alias", "backup", { rootPath: "pix2" })).resolves.toMatchObject({ role: "backup" });
  });
});

describe("a changed policy", () => {
  const favourites = async () => {
    const w = await placementWorld();
    const [r2, b2, nas] = [await w.bucket("r2", "primary"), await w.bucket("b2", "backup"), await w.bucket("nas", "spare")];
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: [r2.id, b2.id, nas.id] }));
    const make = (rules: unknown) => w.call("/storage/policies", "POST", { name: "F", isDefault: true, rules }).then((r) => data<StoragePolicy>(r));
    return { ...w, r2, b2, nas, pool, make };
  };

  it("asks for a third copy of a photo when it becomes a favourite", async () => {
    const w = await favourites();
    await w.make([{ match: { favourite: true }, copies: [{ pool: w.pool.id, count: 3 }] }]);
    const [a, b] = [await w.photo(), await w.photo()];
    await w.settle();
    await w.post("/assets:update", { assetIds: [a], favourite: true });
    await w.settle();
    expect(conOf(await w.copies(a))).toEqual([w.r2.id, w.b2.id, w.nas.id].sort());
    expect(conOf(await w.copies(b))).toEqual([w.r2.id, w.b2.id].sort());
  });

  it("follows photos into an album", async () => {
    const w = await favourites();
    const id = await w.photo();
    const album = await w.post<{ id: string }>("/albums", { name: "Trip" });
    await w.make([{ match: { album: album.id }, copies: [{ pool: w.pool.id, count: 3 }] }]);
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
    await w.post(`/albums/${album.id}/assets`, { assetIds: [id] });
    await w.settle();
    expect(await w.copies(id)).toHaveLength(3);
  });

  it("follows a photo as it grows old, without being asked", async () => {
    const w = await favourites();
    await w.make([{ match: { age_gt_days: 30 }, copies: [{ pool: w.pool.id, count: 3 }] }]);
    const id = await w.photo();
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
    pass(31 * 24 * HOUR);
    await w.settle();
    expect(await w.copies(id)).toHaveLength(3);
  });

  it("keeps what a rule no longer asks for", async () => {
    const w = await favourites();
    const id = await w.photo();
    const nas = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "R2", connectionIds: [w.r2.id] }));
    await w.make([{ match: { any: true }, copies: [{ pool: nas.id, count: 1 }] }]);
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
  });
});

describe("a photo that could not get all its copies", () => {
  it("is stored with those it can have, says why, and gets the rest when the provider is back", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    await w.bucket("b2", "backup");
    w.buckets.get("b2.test")!.down = true;
    const id = await w.photo();
    expect(await w.state(id)).toBe("last_copy");
    expect(await w.waiting()).toMatchObject([{ asset_id: id, held: 1, missing: 1 }]);
    await w.settle();
    expect(await w.copies(id)).toHaveLength(1);
    w.buckets.get("b2.test")!.down = false;
    await w.settleFor(3);
    expect(await w.copies(id)).toHaveLength(2);
    expect(await w.state(id)).toBe("ok");
    expect(await w.waiting()).toEqual([]);
  });

  it("is dropped from the queue when it is deleted, and leaves no file behind", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    const id = await w.photo();
    const b2 = await w.bucket("b2", "backup");
    // Deleted for good after its copy is written and before that is written down.
    let deleted = false;
    w.hook.before = async (host, method, key) => {
      if (deleted || host !== "b2.test" || method !== "PUT" || key.includes(".pixelroll")) return;
      deleted = true;
      await w.post("/assets:trash", { assetIds: [id] });
      await w.post("/assets:delete", { assetIds: [id] });
      await w.settled();
    };
    await w.settleFor(3);
    expect(deleted).toBe(true);
    expect(await w.rows("SELECT * FROM photos_replica WHERE connection_id = ?", b2.id)).toEqual([]);
    expect(w.on("b2")).toEqual([]);
    expect(w.on("r2")).toEqual([expect.stringContaining("/.photos/trash/")]);
    pass(8 * 24 * 60 * 60 * 1000);
    await w.settle();
    expect(w.on("r2")).toEqual([]);
    expect(await w.waiting()).toEqual([]);
  });
});

describe("two at once", () => {
  it("removing one copy each never leaves none", async () => {
    for (let round = 0; round < 12; round++) {
      const w = await placementWorld();
      const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
      const id = await w.photo();
      const layout = await layoutOf(w.env as never, (await contextForTenant(w.env as never, w.tenantId, "test"))!);
      const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
      const rows = await w.rows<CopyRow>("SELECT * FROM photos_replica WHERE asset_id = ?", id);
      // Answers come in another order each time.
      let k = round;
      w.hook.before = async () => void (await new Promise((r) => setTimeout(r, (k = (k * 7 + 3) % 11))));
      // As two keepers would that both think the other's copy stays.
      const out = await Promise.all(rows.map((r) => removeCopy(w.env as never, ctx, layout, r, r.size_bytes, { groups: [{ from: [a.id, b.id], count: 1 }], spread: null }, "test")));
      w.hook.before = undefined;
      expect(out.filter((o) => o.done).length).toBeLessThanOrEqual(1);
      expect((await w.vouched()).get(id)).toBeGreaterThanOrEqual(1);
      expect((await w.copies(id)).filter((c) => c.state === "ok").length).toBeGreaterThanOrEqual(1);
      restoreGlobals();
    }
  });
});

it("reads the one copy that answers before another goes on the strength of it", async () => {
  const w = await placementWorld();
  const [a, b, c] = [await w.bucket("a", "primary"), await w.bucket("b", "backup"), await w.bucket("c", "backup")];
  const id = await w.photo();
  await w.settle();
  expect(await w.copies(id)).toHaveLength(3);
  // c holds other bytes under the checksum it had; b says nothing at the moment. One copy is enough, on either.
  const [key] = w.originals("c");
  const o = w.buckets.get("c.test")!.objects.get(key!)!;
  w.buckets.get("c.test")!.objects.set(key!, { ...o, body: o.body.slice().reverse() });
  w.buckets.get("b.test")!.down = true;
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  const layout = await layoutOf(w.env as never, ctx);
  const [row] = await w.rows<CopyRow>("SELECT * FROM photos_replica WHERE asset_id = ? AND connection_id = ?", id, a.id);
  const out = await removeCopy(w.env as never, ctx, layout, row!, row!.size_bytes, { groups: [{ from: [b.id, c.id], count: 1 }], spread: "provider" }, "test");
  expect(out).toMatchObject({ done: false });
  expect(w.originals("a")).toHaveLength(1);
  expect((await w.copies(id)).map((r) => [r.connection_id, r.state]).sort()).toEqual([[a.id, "ok"], [b.id, "ok"], [c.id, "suspect"]].sort());
});
