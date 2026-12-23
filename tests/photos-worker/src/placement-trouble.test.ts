import type { StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import type { PolicyDryRun, RepairQueue, StoragePool } from "@saas/contracts/placement";
import { route } from "@storage-hub-worker/router";
import { data, ORG, pass, restoreGlobals } from "./hub-world";
import { placementWorld, type PlacementWorld } from "./placement-world";

// Things that go wrong while copies are made and taken away. In each of these a
// photo was once lost, or one photo's trouble was every photo's.

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const HOUR = 3_600_000;
const drain = (w: PlacementWorld, c: StorageConnection) => w.call(`/storage/connections/${c.id}/drain`, "POST");
const own = (key: string) => !key.includes(".photos/") && !key.includes(".pixelroll/");
/** As a scrub would leave it. */
const lose = async (w: PlacementWorld, name: string, copy: { id: string; path: string }) => {
  w.buckets.get(`${name}.test`)!.objects.delete(copy.path);
  await w.rows("UPDATE photos_replica SET state = 'missing' WHERE id = ? RETURNING id", copy.id);
};
const survey = (w: PlacementWorld, c: StorageConnection) => w.patch(c, { failureDomain: { location: crypto.randomUUID().slice(0, 8) } });

describe("one bucket under two names", () => {
  const alias = (w: PlacementWorld) => {
    const b = w.buckets.get("a.test")!;
    w.buckets.set("alias.test", { fetchFn: b.fetchFn, objects: b.objects, requests: b.requests } as never);
    return b;
  };

  it("cannot be connected while the first name does not answer, unless a person says it is another place", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const b = alias(w);
    b.down = true;
    await expect(w.bucket("alias", "backup")).rejects.toThrow(/409.*place_unknown/);
    expect(w.revoked).toHaveLength(1);
    await expect(w.bucket("alias", "backup", { separate: true })).resolves.toMatchObject({ role: "backup" });
  });

  it("does not lose the one file there is when the second is drained", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    alias(w).down = true;
    const second = await w.bucket("alias", "backup", { separate: true });
    w.buckets.get("a.test")!.down = false;
    const id = await w.photo();
    await w.run();
    await w.settleFor(2);
    expect(await w.copies(id)).toHaveLength(2);
    expect(w.originals("a")).toHaveLength(1);
    await drain(w, second);
    await w.settleFor(8);
    expect(w.originals("a")).toHaveLength(1);
    expect((await w.copies(id)).map((c) => [c.connection_id, c.state])).toEqual([[a.id, "ok"]]);
    expect((await w.photos(`/assets/${id}/original`)).status).toBe(200);
    expect([...w.buckets.get("a.test")!.objects.keys()].filter((k) => k.includes("connection-check"))).toEqual([]);
  });
});

describe("a connection taken away while a copy on it is being removed", () => {
  it("is refused until the photo's other copies were found where they should be", async () => {
    const w = await placementWorld();
    await w.bucket("z", "primary");
    const a = await w.bucket("a", "backup");
    const id = await w.photo();
    await w.settle();
    const z = (await w.copies(id)).find((r) => r.connection_id !== a.id)!;
    pass(120_000);
    let status = 0;
    await drain(w, a);
    w.hook.before = async (host, method, key) => {
      if (host !== "z.test" || method !== "HEAD" || !own(key) || status) return;
      status = -1;
      w.buckets.get("z.test")!.objects.delete(z.path);
      status = (await w.call(`/storage/connections/${a.id}`, "DELETE")).status;
    };
    await w.settleFor(5);
    expect(status).toBe(409);
    // It was the last one; the other was made again from it.
    expect((await w.vouched()).get(id)).toBeGreaterThan(0);
    expect((await w.photos(`/assets/${id}/original`)).status).toBe(200);
  });
});

describe("a provider's answer nobody expected", () => {
  it("holds up the one photo it is about, and no other", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    const b = await w.bucket("b", "backup");
    const c = await w.bucket("c", "backup");
    const [x, y] = [await w.photo(), await w.photo()];
    await w.settle();
    w.hook.before = (host, method, key) => (host === "b.test" && method === "DELETE" && own(key) ? new Response("<Error><Code>OperationAborted</Code></Error>", { status: 409 }) : undefined);
    await drain(w, b);
    await w.settle();
    await lose(w, "c", (await w.copies(y)).find((r) => r.connection_id === c.id)!);
    await survey(w, a);
    await w.settle();
    expect((await w.copies(y)).filter((r) => r.state === "ok").map((r) => r.connection_id).sort()).toEqual([a.id, c.id].sort());
    w.hook.before = undefined;
    await w.settleFor(8);
    expect(w.originals("b")).toEqual([]);
    expect([...(await w.vouched()).entries()].sort()).toEqual([[x, 2], [y, 2]].sort());
  });

  it("does not take one wrong reading of a photo's only copy for the truth", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const id = await w.photo();
    await w.settle();
    let wrong = 0;
    w.hook.before = (host, method, key) => (host === "a.test" && method === "GET" && key.includes(id) && own(key) && !wrong++ ? new Response("PHOTO NUMBER 1", { status: 200 }) : undefined);
    await w.bucket("b", "backup");
    await w.settleFor(3);
    expect(wrong).toBeGreaterThan(1);
    expect((await w.copies(id)).map((c) => c.state)).toEqual(["ok", "ok"]);
  });

  it("a copy that is truly damaged is still found out", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    const id = await w.photo();
    await w.settle();
    const [copy] = await w.copies(id);
    const o = w.buckets.get("a.test")!.objects.get(copy!.path)!;
    w.buckets.get("a.test")!.objects.set(copy!.path, { ...o, body: o.body.map((x) => x ^ 1) });
    await w.bucket("b", "backup");
    await w.settleFor(3);
    expect((await w.copies(id)).map((c) => [c.connection_id, c.state])).toEqual([[a.id, "suspect"]]);
  });
});

describe("a connection that lost its files", () => {
  it("has the room they took", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    const b = await w.bucket("b", "backup");
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(await w.photo());
    await w.settle();
    await w.patch(b, { capBytes: Math.ceil((await w.connection(b.id)).usedBytes! * 1.3) });
    await w.settle();
    for (const id of ids) await lose(w, "b", (await w.copies(id)).find((c) => c.connection_id === b.id)!);
    await survey(w, a);
    await w.settleFor(3);
    expect(await w.waiting()).toEqual([]);
    expect([...(await w.vouched()).values()].every((n) => n === 2)).toBe(true);
  });
});

describe("a connection that does not answer", () => {
  it("does not hold up a photo elsewhere that lost a copy, and its own photos go on when it is back", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    for (let i = 0; i < 90; i++) await w.photo();
    await w.settle();
    const c = await w.bucket("c", "primary");
    w.buckets.get("a.test")!.down = true;
    const b = await w.bucket("b", "backup", { separate: true });
    await w.settle();
    let id = "";
    for (;;) {
      id = await w.photo();
      const at = (await w.copies(id)).map((r) => r.connection_id);
      if (at.length === 2 && at.includes(c.id) && at.includes(b.id)) break;
    }
    await lose(w, "b", (await w.copies(id)).find((r) => r.connection_id === b.id)!);
    await survey(w, c);
    await w.settle(400);
    expect((await w.copies(id)).filter((r) => r.state === "ok")).toHaveLength(2);
    w.buckets.get("a.test")!.down = false;
    await w.settleFor(8);
    expect([...(await w.vouched()).values()].every((n) => n === 2)).toBe(true);
  }, 60_000);
});

describe("a drain that begins while copies are on their way to that connection", () => {
  it("finds the photos another place at once, or none if they need none", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const b = await w.bucket("b", "backup");
    const ids = [await w.photo(), await w.photo()];
    await w.settle();
    for (const id of ids) await lose(w, "b", (await w.copies(id)).find((c) => c.connection_id === b.id)!);
    await survey(w, b);
    await w.keepers.ring();
    const c = await w.bucket("c", "backup");
    await drain(w, b);
    await w.settle();
    for (const id of ids) expect((await w.copies(id)).filter((r) => r.state === "ok").map((r) => r.connection_id)).toContain(c.id);
    expect(await w.waiting()).toEqual([]);
    expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${b.id}`))).copies).toBe(0);
  });
});

describe("a photo deleted for good while a copy of it is made", () => {
  it("leaves no file behind, even when the new one cannot be deleted at that moment", async () => {
    for (const refuses of [false, true]) {
      const w = await placementWorld();
      const a = await w.bucket("a", "primary");
      const id = await w.photo();
      await w.run();
      await w.settle();
      await w.bucket("b", "backup");
      let deleted = false;
      w.hook.before = async (host, method, key) => {
        if (host !== "b.test" || !own(key)) return undefined;
        if (method === "PUT" && !deleted) {
          deleted = true;
          await w.post("/assets:trash", { assetIds: [id] });
          await w.post("/assets:delete", { assetIds: [id] });
          await w.settled();
        }
        return method === "DELETE" && refuses ? new Response("", { status: 503 }) : undefined;
      };
      await w.settle();
      expect(deleted).toBe(true);
      w.hook.before = undefined;
      await w.settleFor(3);
      if (refuses) {
        expect(await w.rows("SELECT path FROM photos_file_delete")).toHaveLength(w.originals("b").length);
        const { sweepTrash } = await import("@photos-worker/trash");
        pass(25 * HOUR);
        await sweepTrash(w.env as never, Date.now());
      }
      expect([refuses, w.originals("b")]).toEqual([refuses, []]);
      expect(a.id).toBeTruthy();
    }
  });
});

describe("a photo given another file", () => {
  const replace = (w: PlacementWorld, id: string, text: string) => w.photos(`/assets/${id}/original`, { method: "PUT", body: new TextEncoder().encode(text), headers: { "content-type": "image/jpeg" } });

  it("while the keeper looks at it, is not forgotten: what the new file lacks is made", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    await w.bucket("b", "backup");
    const id = await w.photo();
    await w.run();
    await w.settle();
    // The keeper has read the photo, whole with two copies, and is about to write that down.
    await survey(w, a);
    const real = w.env.DB_IDX_00 as D1Database;
    let status = 0;
    w.env.DB_IDX_00 = {
      prepare: (q: string) => real.prepare(q),
      batch: async (stmts: D1PreparedStatement[]) => {
        if (status === 0) {
          status = -1;
          w.buckets.get("b.test")!.down = true;
          status = (await replace(w, id, "another file")).status;
          w.buckets.get("b.test")!.down = false;
        }
        return real.batch(stmts);
      },
    } as unknown as D1Database;
    await w.keepers.ring();
    w.env.DB_IDX_00 = real;
    expect(status).toBe(200);
    await w.settleFor(2);
    expect((await w.copies(id)).map((c) => c.state)).toEqual(["ok", "ok"]);
    expect((await w.vouched()).get(id)).toBe(2);
  });

  it("can be in any number of albums: only those a policy names are asked about", async () => {
    const w = await placementWorld();
    const [a, b] = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    const id = await w.photo();
    await w.run();
    const albums = await Promise.all(Array.from({ length: 400 }, (_, i) => w.post<{ id: string }>("/albums", { name: `A${i}`, assetIds: [id] })));
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "Both", connectionIds: [a.id, b.id] }));
    const one = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "One", connectionIds: [a.id] }));
    await w.call("/storage/policies", "POST", { name: "P", isDefault: true, rules: [{ match: { album: albums[7]!.id }, copies: [{ pool: pool.id, count: 2 }] }, { match: { any: true }, copies: [{ pool: one.id, count: 1 }] }] });
    const hub = w.env.STORAGE_HUB_WORKER as Fetcher;
    const urls: string[] = [];
    w.env.STORAGE_HUB_WORKER = { fetch: (u: string, i?: RequestInit) => (urls.push(String(u)), hub.fetch(u, i)) } as unknown as Fetcher;
    expect((await replace(w, id, "an edited file")).status).toBe(200);
    w.env.STORAGE_HUB_WORKER = hub;
    const asked = urls.find((u) => u.includes(":store"))!;
    expect(asked.length).toBeLessThan(1000);
    expect(decodeURIComponent(asked)).toContain(albums[7]!.id);
    expect(await w.copies(id)).toHaveLength(2);
  });
});

describe("what the repair queue tells", () => {
  it("does not name a photo that its owner locked, to anybody else", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const b = await w.bucket("b", "backup");
    await w.share("usr_admin");
    const [mine, shown] = [await w.photo(), await w.photo()];
    await w.settle();
    await w.rows("UPDATE photos_asset SET visibility = 'locked' WHERE id = ? RETURNING id", mine);
    w.buckets.get("b.test")!.down = true;
    for (const id of [mine, shown]) await lose(w, "b", (await w.copies(id)).find((c) => c.connection_id === b.id)!);
    await survey(w, b);
    await w.keepers.ring();
    const as = async (who: string) => (await data<RepairQueue>(await route(new Request(`https://h/v1/organizations/${ORG}/storage/repairs`, { headers: { "x-actor-subject-id": who, "x-actor-subject-type": "user" } }), w.env as never))).items.map((i) => i.assetId);
    expect((await as("usr_owner")).sort()).toEqual([mine, shown].sort());
    expect(await as("usr_admin")).toEqual([shown]);
  });
});

describe("what a scrub tells", () => {
  it("does not name a photo that its owner locked, to anybody else", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const b = await w.bucket("b", "backup");
    await w.share("usr_admin");
    const [mine, shown] = [await w.photo(), await w.photo()];
    await w.settle();
    await w.rows("UPDATE photos_asset SET visibility = 'locked' WHERE id = ? RETURNING id", mine);
    for (const id of [mine, shown]) w.buckets.get("b.test")!.objects.delete((await w.copies(id)).find((c) => c.connection_id === b.id)!.path);
    const run = await data<{ id: string }>(await w.call("/storage/scrubs", "POST", {}));
    await w.settleFor(1);
    const as = async (who: string) => (await data<{ findings: { assetId: string }[] }>(await route(new Request(`https://h/v1/organizations/${ORG}/storage/scrubs/${run.id}`, { headers: { "x-actor-subject-id": who, "x-actor-subject-type": "user" } }), w.env as never))).findings.map((f) => f.assetId);
    expect((await as("usr_owner")).sort()).toEqual([mine, shown].sort());
    expect(await as("usr_admin")).toEqual([shown]);
  });
});

describe("rules that are not saved yet", () => {
  it("can be tried before there is any policy", async () => {
    const w = await placementWorld();
    const a = await w.bucket("a", "primary");
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "P", connectionIds: [a.id] }));
    const id = await w.photo();
    const rules = [{ match: { any: true }, copies: [{ pool: pool.id, count: 1 }] }];
    const run = await data<PolicyDryRun>(await w.call("/storage/policies:dry-run", "POST", { rules }));
    expect(run.assets).toMatchObject([{ assetId: id, targets: [a.id] }]);
    expect((await w.call("/storage/policies:dry-run", "POST", {})).status).toBe(400);
    expect(await data<unknown[]>(await w.call("/storage/policies"))).toEqual([]);
  });
});
