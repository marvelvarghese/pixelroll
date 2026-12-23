import type { StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import type { Rebalance, StoragePool } from "@saas/contracts/placement";
import { data, errorCode, pass, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const MINUTE = 60_000;

describe("draining a connection", () => {
  it("gives every photo on it a copy elsewhere, and only then lets it be removed", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push(await w.photo());
    await w.run();
    await w.bucket("b", "primary");
    await w.settle();
    pass(2 * MINUTE);
    const detail = async () => data<StorageConnectionDetail>(await w.call(`/storage/connections/${a.id}`));
    expect((await detail()).drain).toBeNull();
    const began = await data<StorageConnectionDetail>(await w.call(`/storage/connections/${a.id}/drain`, "POST"));
    const all = began.copies;
    expect(began.drain).toMatchObject({ copies: all, left: all, finishedAt: null });
    expect(await errorCode(await w.call(`/storage/connections/${a.id}`, "DELETE"))).toEqual([409, "not_drained"]);
    // Part of the way: whatever has gone from here is somewhere else.
    for (let i = 0; i < 3; i++) (await w.keepers.ring(), await w.transfers.ring());
    expect([...(await w.vouched()).values()].every((n) => n >= 1)).toBe(true);
    await w.settle();
    expect(await detail()).toMatchObject({ copies: 0, drain: { copies: all, left: 0, finishedAt: expect.any(String), waiting: {} } });
    expect(w.on("a")).toEqual([]);
    expect([...(await w.vouched()).values()]).toEqual(ids.map(() => 1));
    expect(w.on("b")).toHaveLength(all);
    expect((await w.events()).filter((e) => e.type === "storage.connection.drained")).toHaveLength(1);
    expect((await w.call(`/storage/connections/${a.id}`, "DELETE")).status).toBe(200);
    expect(await (await w.photos(`/assets/${ids[7]}/original`)).text()).toBe("photo number 8");
    expect((await w.photos(`/assets/${ids[7]}/thumbnail`)).status).toBe(200);
  }, 30_000);

  it("says what stands in its way, and goes on when that is gone", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "primary", { capBytes: 5 })];
    const id = await w.photo();
    await w.call(`/storage/connections/${a.id}/drain`, "POST");
    await w.settle();
    const drain = async () => (await data<StorageConnectionDetail>(await w.call(`/storage/connections/${a.id}`))).drain;
    expect(await drain()).toMatchObject({ left: 1, waiting: { connections_full: 1 }, finishedAt: null });
    expect((await w.vouched()).get(id)).toBe(1);
    await w.patch(b, { capBytes: null });
    await w.settle();
    expect(await drain()).toMatchObject({ left: 0, finishedAt: expect.any(String) });
  });

  it("keeps the last copy of a photo when what should take its place is not what it seems", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    const id = await w.photo();
    // The backup's copy is rotten and its provider does not know.
    const o = w.buckets.get("b.test")!.objects.get((await w.copies(id)).find((c) => c.connection_id === b.id)!.path)!;
    o.body = o.body.slice().reverse();
    await w.patch(b, { role: "primary" });
    await w.call(`/storage/connections/${a.id}/drain`, "POST");
    await w.keepers.ring();
    expect((await w.vouched()).get(id)).toBe(1);
    await w.settleFor(3);
    // Found out by reading it, made good from the one being drained, and then that one went.
    expect(w.originals("a")).toEqual([]);
    expect((await w.vouched()).get(id)).toBe(1);
  });

  it("of a connection that is dead: photos are copied from elsewhere, and it can go though its files cannot be deleted", async () => {
    const w = await placementWorld();
    const [, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    await w.bucket("c", "backup");
    const id = await w.photo();
    pass(2 * MINUTE);
    w.buckets.get("b.test")!.down = true;
    await w.call(`/storage/connections/${b.id}/drain`, "POST");
    await w.settleFor(2);
    expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${b.id}`))).copies).toBe(0);
    expect((await w.call(`/storage/connections/${b.id}`, "DELETE")).status).toBe(200);
    expect(await w.copies(id)).toHaveLength(2);
    expect((await w.vouched()).get(id)).toBe(2);
    await w.settleFor(8);
    expect(await w.waiting()).toEqual([]);
  });

  it("can be stopped, and what is there stays", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    await w.bucket("b", "primary", { capBytes: 5 });
    await w.photo();
    await w.call(`/storage/connections/${a.id}/drain`, "POST");
    await w.settle();
    expect(await w.patch(a, { state: "active" })).toMatchObject({ state: "active" });
    await w.settle();
    expect(w.originals("a")).toHaveLength(1);
    expect(await w.waiting()).toEqual([]);
    expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${a.id}`))).drain).toBeNull();
  });

  it("cannot lose a photo that lands while the connection is being removed", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary", { priority: 9 }), await w.bucket("b", "primary", { priority: 1 })];
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "P", strategy: "priority_fill", connectionIds: [a.id, b.id] }));
    await w.call("/storage/policies", "POST", { name: "P", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: pool.id, count: 1 }] }] });
    let removal: Promise<Response> | undefined;
    w.hook.before = async (host, method, key) => {
      if (removal || host !== "a.test" || method !== "PUT" || key.includes(".pixelroll")) return;
      removal = w.call(`/storage/connections/${a.id}`, "DELETE");
      expect(await errorCode(await removal)).toEqual([409, "not_drained"]);
    };
    const id = await w.photo();
    expect(removal).toBeDefined();
    expect(await w.connection(a.id)).toMatchObject({ state: "active" });
    expect((await w.vouched()).get(id)).toBe(1);
  });
});

describe("rebalancing", () => {
  it("does nothing until somebody asks, and then gives a new connection its share", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const N = 60;
    for (let i = 0; i < N; i++) await w.photo();
    await w.bucket("b", "primary");
    await w.settle();
    expect(w.originals("b")).toEqual([]);
    const job = await data<Rebalance>(await w.call("/storage/rebalances", "POST", {}));
    expect(job).toMatchObject({ reason: "asked", state: "running", poolId: null });
    expect(await errorCode(await w.call("/storage/rebalances", "POST", {}))).toEqual([409, "conflict"]);
    await w.settle();
    const [done] = await data<Rebalance[]>(await w.call("/storage/rebalances"));
    const there = w.originals("b").length;
    expect(there).toBeGreaterThan(N * 0.25);
    expect(there).toBeLessThan(N * 0.75);
    expect(done).toMatchObject({ state: "done", planned: there, moved: there, finishedAt: expect.any(String) });
    expect(w.originals("a")).toHaveLength(N - there);
    expect([...(await w.vouched()).values()].every((n) => n === 1)).toBe(true);
    expect((await w.connection((await data<StorageConnection[]>(await w.call("/storage/connections")))[1]!.id)).usedBytes).toBe([...w.buckets.get("b.test")!.objects.values()].reduce((n, o) => n + o.body.byteLength, 0));
    await w.call("/storage/rebalances", "POST", {});
    await w.settle();
    expect((await data<Rebalance[]>(await w.call("/storage/rebalances")))[0]).toMatchObject({ state: "done", planned: 0, moved: 0 });
  });

  it("takes a connection that went over 90% down to 80% by itself, and thumbnails go along", async () => {
    const w = await placementWorld();
    const size = 1000;
    const file = (i: number) => new TextEncoder().encode(String(i).padEnd(size, "."));
    const a = await w.bucket("a", "primary", { capBytes: 40_000 });
    for (let i = 0; i < 30; i++) await w.add(file(i), "image/jpeg");
    await w.bucket("b", "primary");
    await w.patch(a, { priority: 5 });
    await w.settle();
    expect(w.on("b")).toEqual([]);
    await w.patch(a, { capBytes: 32_000 });
    await w.settle();
    const [job] = await data<Rebalance[]>(await w.call("/storage/rebalances"));
    expect(job).toMatchObject({ reason: "high_water", connectionId: a.id, state: "done" });
    const left = (await w.connection(a.id)).usedBytes! / 32_000;
    expect(left).toBeLessThan(0.8);
    expect(left).toBeGreaterThan(0.7);
    expect([...(await w.vouched()).values()].every((n) => n === 1)).toBe(true);
    // Nothing goes back.
    await w.settleFor(3);
    expect((await data<Rebalance[]>(await w.call("/storage/rebalances"))).length).toBe(1);
  });

  it("removes what a changed policy no longer asks for, only when asked", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    const id = await w.photo();
    await w.run();
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "A", connectionIds: [a.id] }));
    await w.call("/storage/policies", "POST", { name: "One", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: pool.id, count: 1 }] }] });
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
    await w.call(`/storage/pools/${pool.id}:rebalance`, "POST");
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
    await w.call("/storage/rebalances", "POST", {});
    await w.settle();
    expect((await w.copies(id)).map((c) => c.connection_id)).toEqual([a.id]);
    expect(w.on("b")).toEqual([]);
    expect(b.id).toBeTruthy();
  });

  it("can be cancelled: what has not begun stays, and nothing is lost", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    for (let i = 0; i < 30; i++) await w.photo();
    await w.bucket("b", "primary");
    await w.settle();
    const job = await data<Rebalance>(await w.call("/storage/rebalances", "POST", {}));
    await w.keepers.ring();
    await w.keepers.ring();
    expect(await data(await w.call(`/storage/rebalances/${job.id}:cancel`, "POST"))).toMatchObject({ state: "canceled", moved: 0 });
    await w.settle();
    expect(w.originals("b")).toEqual([]);
    expect([...(await w.vouched()).values()].every((n) => n === 1)).toBe(true);
    expect(await w.waiting()).toEqual([]);
    expect(await errorCode(await w.call(`/storage/rebalances/${job.id}:cancel`, "POST"))).toEqual([409, "conflict"]);
    expect((await w.call("/storage/rebalances/rbl_00000000000000000000000000:cancel", "POST")).status).toBe(404);
    for (const path of ["/storage/rebalances", `/storage/rebalances/${job.id}:cancel`]) expect((await w.call(path, "POST", {}, "usr_viewer")).status).toBe(403);
  });
});
