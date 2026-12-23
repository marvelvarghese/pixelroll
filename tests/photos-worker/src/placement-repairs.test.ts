import type { PhotoAsset, StorageHealth } from "@saas/contracts/photos";
import type { RepairQueue } from "@saas/contracts/placement";
import { route } from "@storage-hub-worker/router";
import { data, ORG, OTHER_ORG, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

describe("a photo that cannot have its copies", () => {
  it("says so, and why, on the photo, in the queue and in health, until it can", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    const b2 = await w.bucket("b2", "backup", { capBytes: 5 });
    const res = await data<{ asset: PhotoAsset }>(await w.upload(new TextEncoder().encode("a photo"), "image/jpeg"));
    expect(res.asset).toMatchObject({ replicaState: "last_copy", copies: { verified: 1, wanted: 2, reason: "connections_full" } });
    const id = res.asset.id;
    await w.settle();
    const queue = async (actor = "usr_owner", q = "") => data<RepairQueue>(await w.call(`/storage/repairs${q}`, "GET", undefined, actor));
    expect(await queue()).toMatchObject({ items: [{ assetId: id, libraryId: w.libraryId, held: 1, missing: 1, reason: "connections_full", nextTryAt: expect.any(String) }], counts: { connections_full: 1 } });
    const health = async () => data<StorageHealth>(await w.call("/storage/health"));
    expect(await health()).toMatchObject({ replicas: { lastCopy: 1 }, repairs: { waiting: 1, byReason: { connections_full: 1 } } });

    // Room is made: at once, not when its turn comes.
    await w.patch(b2, { capBytes: null });
    await w.settle();
    expect((await w.json<PhotoAsset>(`/assets/${id}`)).copies).toEqual({ verified: 2, wanted: 2 });
    expect(await queue()).toEqual({ items: [], counts: {} });
    expect(await health()).toMatchObject({ replicas: { lastCopy: 0, underReplicated: 0 }, repairs: { waiting: 0, byReason: {} } });
  });

  it("waits for a connection that does not answer, and is seen to when its breaker closes", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    const b2 = await w.bucket("b2", "backup");
    w.buckets.get("b2.test")!.down = true;
    await w.control.prepare("UPDATE storage_connection SET breaker = 'open' WHERE id = ?").bind(b2.id).run();
    const id = await w.photo();
    await w.settle();
    expect(await w.waiting()).toMatchObject([{ asset_id: id, reason: "connections_unavailable", missing: 1 }]);
    w.buckets.get("b2.test")!.down = false;
    expect((await w.call(`/storage/connections/${b2.id}:probe`, "POST")).status).toBe(200);
    await w.settle();
    expect(await w.waiting()).toEqual([]);
    expect(await w.state(id)).toBe("ok");
  });

  it("shows members the photos of their own libraries, and everyone the counts", async () => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    await w.bucket("b2", "backup", { capBytes: 5 });
    for (let i = 0; i < 3; i++) await w.photo();
    await w.settle();
    const of = async (actor: string, q = "") => data<RepairQueue>(await w.call(`/storage/repairs${q}`, "GET", undefined, actor));
    expect((await of("usr_viewer")).items).toEqual([]);
    expect((await of("usr_viewer")).counts).toEqual({ connections_full: 3 });
    await w.share("usr_viewer", "viewer");
    expect((await of("usr_viewer")).items).toHaveLength(3);
    expect((await of("usr_owner", "?reason=lost")).items).toEqual([]);
    const first = (await w.waiting())[0]!;
    expect((await of("usr_owner", `?cursor=${first.risk}.${first.asset_id}`)).items).toHaveLength(2);
    for (const q of ["?cursor=x", "?reason=DROP TABLE"]) expect((await w.call(`/storage/repairs${q}`)).status).toBe(400);
    expect((await w.call("/storage/repairs", "GET", undefined, "usr_stranger")).status).toBe(404);
    expect((await w.call("/storage/repairs", "POST")).status).toBe(405);
  });
});

it("storage health that cannot be counted says so, and never that no photo is at risk", async () => {
  const w = await placementWorld();
  await w.bucket("a", "primary");
  await w.photo();
  const health = async () => data<StorageHealth>(await w.call("/storage/health"));
  expect(await health()).toMatchObject({ status: "ok", connections: { total: 1 }, replicas: { lastCopy: 0 } });
  // photos-worker asks for its own health check, with nobody signed in.
  const internal = await route(new Request(`https://h/v1/organizations/${ORG}/storage/health`, { headers: { "x-internal-actor": "photos-worker" } }), w.env as never);
  expect(await data<StorageHealth>(internal)).toMatchObject({ status: "ok", connections: { total: 1 } });
  const db = w.env.DB_IDX_00 as D1Database;
  w.env.DB_IDX_00 = { prepare: () => { throw new Error("D1 is not there"); } } as unknown as D1Database;
  expect(await health()).toMatchObject({ status: "degraded", controlShard: { ok: true }, poolLedger: { ok: true }, connections: null, replicas: null, repairs: null, lastScrub: null });
  w.env.DB_IDX_00 = db;
  // None is an answer too, where there is nothing.
  expect(await data<StorageHealth>(await w.call("/storage/health", "GET", undefined, "usr_owner", OTHER_ORG))).toMatchObject({ status: "ok", connections: { total: 0 }, replicas: { lost: 0 } });
});
