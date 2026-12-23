import type { PhotoAsset, StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import type { PolicyRule, StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { data, errorCode, pass, restoreGlobals } from "./hub-world";
import { placementWorld, type PlacementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const DAY = 86_400_000;

it.each([1, 5])("brings back the only copy, of %i GB, that was deleted at its provider, and believes it", async (gb) => {
  const w = await placementWorld();
  w.locks.add("vault");
  const safe = await w.bucket("vault", "primary");
  const pool = (await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "V", connectionIds: [safe.id] }))).id;
  expect((await w.call("/storage/policies", "POST", { name: "V", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool, count: 1 }], lock: { pool, days: 90, mode: "governance" } }] })).status).toBe(201);
  const id = await w.photo();
  await w.settle();
  const copy = (await w.copies(id))[0]!;
  const size = gb * 1024 ** 3;
  await w.rows("UPDATE photos_replica SET size_bytes = ? WHERE asset_id = ? RETURNING id", size, id);
  await w.rows("UPDATE photos_asset SET size_bytes = ? WHERE id = ? RETURNING id", size, id);
  const { objects, versions } = w.buckets.get("vault.test")!;
  w.hook.before = (_h, method, key) => {
    const o = objects.get(key.replace(/^photos\//, ""));
    return method === "HEAD" && o && key.endsWith(copy.path) ? new Response(null, { headers: { "content-length": String(size), etag: `"${o.etag}"` } }) : undefined;
  };
  objects.delete(copy.path);
  await w.call("/storage/scrubs", "POST", {});
  await w.settle();
  expect([objects.has(copy.path), await w.state(id)]).toEqual([true, "ok"]);

  // Written over is another matter: what comes back is a new file, and is only believed when it can be read.
  objects.set(copy.path, { ...objects.get(copy.path)!, body: new Uint8Array(3), etag: "f".repeat(32) });
  const before = versions.get(copy.path)!.length;
  await w.call("/storage/scrubs", "POST", {});
  await w.settleFor(30);
  expect(versions.get(copy.path)!.length - before).toBe(gb === 1 ? 1 : 0);
});

/** One copy on `own`, one on `vault`, whose bucket has Object Lock; the rules lock the second for `days`. */
async function vault(days = 30, mode: "governance" | "compliance" = "governance") {
  const w = await placementWorld();
  w.locks.add("vault");
  const [own, safe] = [await w.bucket("own", "primary"), await w.bucket("vault", "backup")];
  const pool = async (name: string, ...c: StorageConnection[]) => (await data<StoragePool>(await w.call("/storage/pools", "POST", { name, connectionIds: c.map((x) => x.id) }))).id;
  const [a, b] = [await pool("Own", own), await pool("Vault", safe)];
  const rules = (lock: PolicyRule["lock"]): PolicyRule[] => [{ match: { any: true }, copies: [{ pool: a, count: 1 }, { pool: b, count: 1 }], ...(lock ? { lock } : {}) }];
  const save = (lock: PolicyRule["lock"], more: Record<string, unknown> = {}) => w.call("/storage/policies", "POST", { name: "V", isDefault: true, rules: rules(lock), ...more });
  const locked = async (id: string) => (await w.rows<{ locked_until: number | null }>("SELECT locked_until FROM photos_replica WHERE asset_id = ? AND connection_id = ?", id, safe.id))[0]?.locked_until ?? null;
  /** What the bucket itself says of the photo's copy. */
  const atBucket = async (id: string) => w.buckets.get("vault.test")!.versions.get((await w.copies(id)).find((c) => c.connection_id === safe.id)!.path)!;
  return { ...w, own, safe, a, b, rules, save, locked, atBucket, lock: { pool: b, days, mode } };
}
const erase = async (w: PlacementWorld, id: string) => {
  await w.post("/assets:trash", { assetIds: [id] });
  await w.post("/assets:delete", { assetIds: [id] });
  await w.settled();
};

describe("locking a copy", () => {
  it("locks the one copy a rule names, of photos from before and after, and once", async () => {
    const w = await vault();
    const before = await w.photo();
    await w.settle();
    expect((await w.save(w.lock)).status).toBe(201);
    await w.settle();
    const after = await w.photo();
    await w.settle();
    for (const id of [before, after]) {
      expect((await w.locked(id))! - Date.now()).toBeGreaterThan(29 * DAY);
      expect((await w.atBucket(id))[0]!.lock).toMatchObject({ mode: "GOVERNANCE", until: await w.locked(id) });
      const [asset] = [await w.json<{ copies: PhotoAsset["copies"] }>(`/assets/${id}`)];
      expect(asset.copies.lockedUntil).toBe(new Date((await w.locked(id))!).toISOString());
      expect(w.buckets.get("own.test")!.versions.size).toBe(0);
    }
    expect(await w.waiting()).toEqual([]);
    // Not again and again: it ends when it ends.
    const until = await w.locked(before);
    pass(31 * DAY);
    await w.settle();
    expect(await w.locked(before)).toBe(until);
    expect((await w.json<{ copies: PhotoAsset["copies"] }>(`/assets/${before}`)).copies.lockedUntil).toBeUndefined();
  });

  it("is refused where no bucket can do it, and compliance needs a yes of its own", async () => {
    const w = await vault(1, "compliance");
    expect(await errorCode(await w.save({ ...w.lock, pool: w.a }))).toEqual([400, "policy_invalid"]);
    expect(await errorCode(await w.save(w.lock))).toEqual([409, "confirmation_required"]);
    expect(await errorCode(await w.save(w.lock, { acceptCompliance: "yes" }))).toEqual([409, "confirmation_required"]);
    expect((await w.save(w.lock, { acceptCompliance: true })).status).toBe(201);
    const [p] = await data<StoragePolicy[]>(await w.call("/storage/policies"));
    // Changing the rules asks again.
    expect(await errorCode(await w.call(`/storage/policies/${p!.id}`, "PATCH", { rules: w.rules({ ...w.lock, days: 400 }) }))).toEqual([409, "confirmation_required"]);
    for (const lock of [{ ...w.lock, days: 0 }, { ...w.lock, days: 3651 }, { ...w.lock, mode: "forever" }, { ...w.lock, pool: "pol_x" }, { days: 1 }, "yes"]) expect(await errorCode(await w.save(lock as never, { acceptCompliance: true }))).toEqual([400, "policy_invalid"]);
    expect((await w.save(null)).status).toBe(201);
  });

  it("does not lock a copy that is damaged: it is repaired first", async () => {
    const w = await vault();
    const id = await w.photo();
    await w.settle();
    const bad = (await w.copies(id)).find((c) => c.connection_id === w.safe.id)!;
    Object.assign(w.buckets.get("vault.test")!.objects.get(bad.path)!, { body: new TextEncoder().encode("1 rebmun otohp"), etag: "changed" });
    await w.save(w.lock);
    await w.settle();
    expect(w.buckets.get("vault.test")!.versions.get(bad.path)!.some((v) => v.lock)).toBe(false);
    expect((await w.atBucket(id))[0]!.lock).toBeDefined();
    expect((await w.vouched()).get(id)).toBe(2);
  });

  it("brings back a locked copy that a thief deleted or wrote over, though no other is left", async () => {
    const w = await vault();
    await w.save(w.lock);
    const [x, y] = [await w.photo(), await w.photo()];
    await w.settle();
    const at = async (id: string, c: StorageConnection) => (await w.copies(id)).find((r) => r.connection_id === c.id)!.path;
    const [own, safe] = [w.buckets.get("own.test")!, w.buckets.get("vault.test")!];
    own.objects.delete(await at(x, w.own));
    own.objects.delete(await at(y, w.own));
    safe.objects.delete(await at(x, w.safe));
    safe.objects.set(await at(y, w.safe), { body: new TextEncoder().encode("pay me"), etag: "ransom", meta: {}, at: 0 });
    await w.call("/storage/scrubs", "POST", {});
    await w.settleFor(2);
    expect([...(await w.vouched()).values()]).toEqual([2, 2]);
    expect([await w.state(x), await w.state(y)]).toEqual(["ok", "ok"]);
    // The one that was written over is a new file there, and was locked anew.
    expect((await w.atBucket(y))[0]!.lock).toBeDefined();
    expect(await w.waiting()).toEqual([]);
  });
});

describe("what a lock does not stop", () => {
  it("a photo can be deleted; its locked file goes when it may, and not a day before", async () => {
    const w = await vault(30);
    await w.save(w.lock);
    const id = await w.photo();
    await w.settle();
    const path = (await w.copies(id)).find((c) => c.connection_id === w.safe.id)!.path;
    await erase(w, id);
    await w.settle();
    expect(w.on("own")).toEqual([expect.stringContaining("/trash/")]);
    expect(w.on("vault")).toEqual([path]);
    pass(8 * DAY);
    await w.settle();
    expect(w.on("own")).toEqual([]);
    // Not even when somebody empties the trash.
    await w.call(`/storage/connections/${w.safe.id}/trash:empty`, "POST");
    await w.settle();
    expect(w.on("vault")).toEqual([path]);
    expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${w.safe.id}`))).trash.files).toBe(1);
    pass(23 * DAY);
    await w.settle();
    expect(w.on("vault")).toEqual([]);
  });

  it("a connection with locked copies can be emptied and removed; the photos have others first", async () => {
    const w = await vault(30);
    await w.save(w.lock);
    const id = await w.photo();
    await w.settle();
    w.locks.add("next");
    const next = await w.bucket("next", "backup");
    await w.call(`/storage/pools/${w.b}`, "PATCH", { connectionIds: [w.safe.id, next.id] });
    pass(DAY);
    await w.call(`/storage/connections/${w.safe.id}/drain`, "POST");
    await w.settle();
    const d = await data<StorageConnectionDetail>(await w.call(`/storage/connections/${w.safe.id}`));
    expect(d).toMatchObject({ copies: 0, drain: { left: 0, finishedAt: expect.any(String) }, trash: { files: 1 } });
    expect((await w.vouched()).get(id)).toBe(2);
    // The new copy was locked in its turn.
    const copy = (await w.copies(id)).find((c) => c.connection_id === next.id)!;
    expect(w.buckets.get("next.test")!.versions.get(copy.path)![0]!.lock).toBeDefined();
    expect(w.on("vault")).toHaveLength(1);
    expect((await w.call(`/storage/connections/${w.safe.id}`, "DELETE")).status).toBe(200);
  });

  it("a rebalance leaves a locked copy alone, and a direct delete is refused", async () => {
    const w = await vault(30);
    await w.save(w.lock);
    const id = await w.photo();
    await w.settle();
    await w.call("/storage/policies", "POST", { name: "One", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: w.a, count: 1 }] }] });
    await w.settle();
    await w.call("/storage/rebalances", "POST", {});
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
    const path = (await w.copies(id)).find((c) => c.connection_id === w.safe.id)!.path;
    const res = await (w.env as { STORAGE_HUB_WORKER: Fetcher }).STORAGE_HUB_WORKER.fetch(`https://hub/v1/internal/tenants/${w.tenantId}/connections/${w.safe.id}/objects?path=${encodeURIComponent(path)}`, { method: "DELETE", headers: { "x-internal-actor": "photos-worker" } });
    expect(await errorCode(res)).toEqual([409, "locked"]);
    pass(31 * DAY);
    await w.call("/storage/rebalances", "POST", {});
    await w.settle();
    expect(await w.copies(id)).toHaveLength(1);
  });
});

describe("rules that lock for good are agreed to each time they come to count for more photos", () => {
  const sorry = [409, "confirmation_required"];
  /** A policy with a compliance lock that is not in use, and a second one with none. */
  async function idle() {
    const w = await vault(1, "compliance");
    const id = await w.photo();
    await w.settle();
    const made = await data<StoragePolicy>(await w.save(w.lock, { isDefault: false, acceptCompliance: true }));
    const plain = await data<StoragePolicy>(await w.save(null, { name: "Plain", isDefault: false }));
    const count = async () => (await w.settle(), (await w.rows("SELECT id FROM photos_replica WHERE locked_until IS NOT NULL")).length);
    const library = (body: unknown) => w.photos(`/libraries/${w.libraryId}`, { method: "PATCH", body: JSON.stringify(body) });
    const policy = (p: StoragePolicy, body: unknown) => w.call(`/storage/policies/${p.id}`, "PATCH", body as Record<string, unknown>);
    expect(await count()).toBe(0);
    return { ...w, id, made, plain, count, library, set: policy };
  }

  it("by a library's owner, who gives it such a policy", async () => {
    const w = await idle();
    for (const more of [{}, { acceptCompliance: false }, { acceptCompliance: "yes" }]) expect(await errorCode(await w.library({ policyId: w.made.id, name: "New", ...more }))).toEqual(sorry);
    // Nothing of a refused change is kept.
    expect((await w.json<{ libraries: { name: string; policyId: string | null }[] }>("/tenants/current")).libraries[0]).toMatchObject({ name: "Photos", policyId: null });
    expect(await w.count()).toBe(0);
    expect((await w.library({ policyId: w.plain.id })).status).toBe(200);
    expect((await w.library({ policyId: w.made.id, acceptCompliance: true })).status).toBe(200);
    expect(await w.count()).toBe(1);
    // It follows it already.
    expect((await w.library({ policyId: w.made.id, name: "Ours" })).status).toBe(200);
  });

  it("by a library's owner, who goes back to a default that locks", async () => {
    const w = await idle();
    expect((await w.library({ policyId: w.plain.id })).status).toBe(200);
    expect((await w.set(w.made, { isDefault: true, acceptCompliance: true })).status).toBe(200);
    expect(await errorCode(await w.library({ policyId: null }))).toEqual(sorry);
    expect(await w.count()).toBe(0);
    expect((await w.library({ policyId: null, acceptCompliance: true })).status).toBe(200);
    expect(await w.count()).toBe(1);
    // By name or as the default, it is the same policy.
    expect((await w.library({ policyId: w.made.id })).status).toBe(200);
  });

  it("by who makes such a policy the default, without sending its rules", async () => {
    const w = await idle();
    expect(await errorCode(await w.set(w.made, { isDefault: true }))).toEqual(sorry);
    expect(await errorCode(await w.set(w.made, { isDefault: true, name: "X" }))).toEqual(sorry);
    expect((await data<StoragePolicy>(await w.call(`/storage/policies/${w.made.id}`)))).toMatchObject({ isDefault: false, name: "V", version: 1 });
    expect(await w.count()).toBe(0);
    expect((await w.set(w.made, { isDefault: true, acceptCompliance: true })).status).toBe(200);
    expect(await w.count()).toBe(1);
    // What adds no photo to it asks nothing.
    for (const body of [{ isDefault: true }, { name: "Y" }, { isDefault: false }]) expect((await w.set(w.made, body)).status).toBe(200);
  });

  it("a policy whose buckets cannot lock any more does not become the default", async () => {
    const w = await idle();
    expect((await w.call(`/storage/pools/${w.b}`, "PATCH", { connectionIds: [w.own.id], acceptCompliance: true })).status).toBe(200);
    expect(await errorCode(await w.set(w.made, { isDefault: true, acceptCompliance: true }))).toEqual([400, "policy_invalid"]);
  });

  it("by who changes the pool they lock in", async () => {
    const w = await idle();
    w.locks.add("next");
    const next = await w.bucket("next", "backup");
    const pool = (id: string, body: Record<string, unknown>) => w.call(`/storage/pools/${id}`, "PATCH", body);
    const members = async () => (await data<StoragePool>(await w.call(`/storage/pools/${w.b}`))).connectionIds;
    for (const body of [{ connectionIds: [w.safe.id, next.id] }, { connectionIds: [next.id] }, { strategy: "priority_fill" }]) {
      const res = await pool(w.b, body);
      expect(((await res.clone().json()) as { error: { details: unknown } }).error.details).toEqual({ policies: [{ id: w.made.id, name: "V" }] });
      expect(await errorCode(res)).toEqual(sorry);
    }
    expect(await members()).toEqual([w.safe.id]);
    // Its name, and what it is already, change nothing; nor does a pool they do not lock in.
    expect((await pool(w.b, { name: "Safe", connectionIds: [w.safe.id], strategy: "rendezvous" })).status).toBe(200);
    expect((await pool(w.a, { connectionIds: [w.own.id, next.id] })).status).toBe(200);
    expect((await pool(w.b, { connectionIds: [w.safe.id, next.id], acceptCompliance: true })).status).toBe(200);
    expect(await members()).toHaveLength(2);
  });

  it("a lock that can be taken off needs none of it", async () => {
    const w = await vault(1, "governance");
    const p = await data<StoragePolicy>(await w.save(w.lock, { isDefault: false }));
    expect((await w.photos(`/libraries/${w.libraryId}`, { method: "PATCH", body: JSON.stringify({ policyId: p.id }) })).status).toBe(200);
    expect((await w.call(`/storage/policies/${p.id}`, "PATCH", { isDefault: true })).status).toBe(200);
    expect((await w.call(`/storage/pools/${w.b}`, "PATCH", { strategy: "balance" })).status).toBe(200);
  });
});
