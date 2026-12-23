import type { PhotoAsset, StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import type { PolicyDryRun, PolicyRule, ScrubRun, StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { readShardHeader } from "@saas/storage-adapters";
import { data, errorCode, pass, restoreGlobals } from "./hub-world";
import { placementWorld, type PlacementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const DAY = 86_400_000;

/** `n` buckets, each its own provider, and a policy that keeps photos as k+m shards on them. */
async function sharding(n = 6, k = 4, m = 2, copies: PolicyRule["copies"] = []) {
  const w = await placementWorld();
  const cons: StorageConnection[] = [];
  for (let i = 0; i < n; i++) cons.push(await w.bucket(`c${i}`, "primary"));
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
  const rules: PolicyRule[] = [{ match: { any: true }, copies, erasure: { pool: pool.id, k, m } }];
  const policy = await data<StoragePolicy>(await w.call("/storage/policies", "POST", { name: "Shards", isDefault: true, rules }));
  const shards = (id: string) => w.rows<{ id: string; shard_index: number; connection_id: string; path: string; state: string }>("SELECT id, shard_index, connection_id, path, state FROM photos_shard WHERE asset_id = ? ORDER BY shard_index, id", id);
  const nameOf = (id: string) => cons.find((c) => c.id === id)!.label;
  const read = async (id: string, headers: Record<string, string> = {}) => {
    const res = await w.photos(`/assets/${id}/original`, { headers });
    return [res.status, await res.text()];
  };
  const files = () => cons.map((c) => w.on(c.label).length);
  return { ...w, cons, pool, rules, policy, shards, nameOf, read, files };
}
type World = Awaited<ReturnType<typeof sharding>>;
const view = async (w: PlacementWorld, id: string) => (await w.json<PhotoAsset>(`/assets/${id}`)).copies;

/** Every shard of the photo is there once, on a connection of its own, and says what it is. */
async function whole(w: World, id: string, n = 6): Promise<void> {
  const rows = await w.shards(id);
  expect(rows.map((r) => [r.shard_index, r.state])).toEqual(Array.from({ length: n }, (_, i) => [i, "ok"]));
  expect(new Set(rows.map((r) => r.connection_id)).size).toBe(n);
  for (const r of rows) expect(readShardHeader(w.buckets.get(`${w.nameOf(r.connection_id)}.test`)!.objects.get(r.path)!.body)).toMatchObject({ index: r.shard_index });
}

describe("a photo kept as shards", () => {
  it("is uploaded whole, cut, and only then the whole copies go", async () => {
    const w = await sharding();
    const id = await w.photo();
    expect(await w.copies(id)).toHaveLength(2);
    expect(await view(w, id)).toMatchObject({ verified: 2, wanted: 3, reason: "shards_wanted" });
    expect(await w.shards(id)).toEqual([]);
    await w.run();
    await w.settle();
    expect(await w.copies(id)).toEqual([]);
    await whole(w, id);
    expect(await w.state(id)).toBe("ok");
    expect(await view(w, id)).toEqual({ verified: 1, wanted: 1, shards: { held: 6, wanted: 6, needed: 4 } });
    expect(await w.waiting()).toEqual([]);
    // No file on any service is the photo.
    for (const b of w.buckets.values()) for (const o of b.objects.values()) expect(new TextDecoder().decode(o.body)).not.toBe("photo number 1");
    expect(await w.read(id)).toEqual([200, "photo number 1"]);
    expect(await w.read(id, { range: "bytes=6-11" })).toEqual([206, "number"]);
    expect((await w.photos(`/assets/${id}/thumbnail`)).status).toBe(200);
    // What it takes is counted: shards, and thumbnails.
    for (const c of w.cons) expect((await w.connection(c.id)).usedBytes).toBe([...w.buckets.get(`${c.label}.test`)!.objects.values()].reduce((n, o) => n + o.body.byteLength, 0));
  });

  it("photos from before are cut too, and one that has its shards is left alone", async () => {
    const w = await placementWorld();
    const cons = [];
    for (let i = 0; i < 3; i++) cons.push(await w.bucket(`c${i}`, i ? "backup" : "primary"));
    const ids = [await w.photo(), await w.photo()];
    await w.settle();
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
    await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] });
    await w.settle();
    expect(await w.rows("SELECT asset_id FROM photos_replica WHERE asset_id IS NOT NULL")).toEqual([]);
    expect(await w.rows("SELECT asset_id FROM photos_shard")).toHaveLength(6);
    const before = [...w.buckets.values()].flatMap((b) => b.requests.length);
    pass(8 * DAY);
    await w.settle();
    const wrote = [...w.buckets.values()].flatMap((b, i) => b.requests.slice(before[i]).filter((r) => r.method === "PUT"));
    expect(wrote).toEqual([]);
    expect(await (await w.photos(`/assets/${ids[1]}/original`)).text()).toBe("photo number 2");
  });

  it("is read with two of six services gone, and lost only with three", async () => {
    const w = await sharding();
    const id = await w.photo();
    await w.settle();
    const at = await w.shards(id);
    const down = (i: number) => (w.buckets.get(`${w.nameOf(at[i]!.connection_id)}.test`)!.down = true);
    down(0);
    down(3);
    expect(await w.read(id)).toEqual([200, "photo number 1"]);
    expect(await w.read(id, { range: "bytes=0-4" })).toEqual([206, "photo"]);
    down(5);
    expect((await w.read(id))[0]).toBe(404);
  });

  it("is rebuilt after two of its six services are taken away: 4+2 done", async () => {
    const w = await sharding();
    const ids = [await w.photo(), await w.photo(), await w.photo()];
    await w.settle();
    pass(2 * 60_000);
    // Two providers are dead: nothing can be read from them or deleted there.
    const dead = [w.cons[1]!, w.cons[4]!];
    for (const c of dead) w.buckets.get(`${c.label}.test`)!.down = true;
    const fresh = [await w.bucket("n1", "primary", { separate: true }), await w.bucket("n2", "primary", { separate: true })];
    w.cons.push(...fresh);
    await w.call(`/storage/pools/${w.pool.id}`, "PATCH", { connectionIds: w.cons.map((c) => c.id) });
    for (const c of dead) await w.call(`/storage/connections/${c.id}/drain`, "POST");
    await w.settleFor(3);
    for (const c of dead) {
      expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${c.id}`))).copies).toBe(0);
      expect((await w.call(`/storage/connections/${c.id}`, "DELETE")).status).toBe(200);
    }
    await w.settle();
    for (const id of ids) {
      await whole(w, id);
      expect((await w.shards(id)).some((r) => dead.some((d) => d.id === r.connection_id))).toBe(false);
      expect(await w.state(id)).toBe("ok");
    }
    await w.settleFor(8);
    expect(await w.waiting()).toEqual([]);
    // And it can lose two more.
    for (const c of [w.cons[0]!, w.cons[2]!]) w.buckets.get(`${c.label}.test`)!.down = true;
    for (const [i, id] of ids.entries()) expect(await w.read(id)).toEqual([200, `photo number ${i + 1}`]);
  });
});

describe("keeping shards right", () => {
  it("a scrub finds one that is gone and one that is damaged, and they are made again as they were", async () => {
    const w = await sharding();
    const id = await w.photo();
    await w.settle();
    const at = await w.shards(id);
    const bucket = (i: number) => w.buckets.get(`${w.nameOf(at[i]!.connection_id)}.test`)!;
    const was = [1, 4].map((i) => bucket(i).objects.get(at[i]!.path)!.body.slice());
    bucket(1).objects.delete(at[1]!.path);
    const o = bucket(4).objects.get(at[4]!.path)!;
    o.body = o.body.slice();
    o.body[130]! ^= 1;
    o.etag = "changed";
    await w.call("/storage/scrubs", "POST", {});
    await w.settle();
    await whole(w, id);
    const now = await w.shards(id);
    for (const [n, i] of [1, 4].entries()) expect(bucket(i).objects.get(now[i]!.path)!.body).toEqual(was[n]);
    const [run] = await data<ScrubRun[]>(await w.call("/storage/scrubs"));
    expect(run).toMatchObject({ missing: 1, mismatch: 1, repaired: 2 });
    expect(await w.state(id)).toBe("ok");
  });

  it("does not make a shard from one that rotted unseen: that one is found out instead", async () => {
    const w = await sharding();
    const id = await w.photo();
    await w.settle();
    const at = await w.shards(id);
    const bucket = (i: number) => w.buckets.get(`${w.nameOf(at[i]!.connection_id)}.test`)!;
    // Its provider says it is as it was.
    const o = bucket(2).objects.get(at[2]!.path)!;
    o.body = o.body.slice();
    o.body[129]! ^= 0xff;
    bucket(0).objects.delete(at[0]!.path);
    await w.call("/storage/scrubs", "POST", {});
    await w.settleFor(3);
    await whole(w, id);
    expect(await w.read(id)).toEqual([200, "photo number 1"]);
    const sums = (await w.rows<{ sums: string }>("SELECT sums FROM photos_erasure"))[0]!;
    for (const r of await w.shards(id)) {
      const body = w.buckets.get(`${w.nameOf(r.connection_id)}.test`)!.objects.get(r.path)!.body;
      expect(Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(body))).toString("hex")).toBe((JSON.parse(sums.sums) as string[])[r.shard_index]);
    }
  });

  it("never lets the last whole copy go on the strength of a shard that is not right", async () => {
    const w = await sharding();
    const id = await w.photo();
    // Every shard that is written to c3 rots at once, and its provider does not know.
    const rotten = new Set<string>();
    w.hook.after = () => {
      for (const [k, o] of w.buckets.get("c3.test")!.objects) if (k.includes("/shards/") && !rotten.has(k)) (rotten.add(k), (o.body = o.body.map((b, i) => (i === 127 ? b ^ 1 : b))));
    };
    await w.settleFor(2);
    const left = await w.copies(id);
    expect(left.length).toBeGreaterThan(0);
    expect((await w.vouched()).get(id)).toBeGreaterThan(0);
    w.hook.after = undefined;
    await w.settleFor(30);
    expect(await w.copies(id)).toEqual([]);
    await whole(w, id);
  });

  it("stays whole when there are too few places for its shards", async () => {
    const w = await sharding(5);
    expect(w.policy.warnings).toEqual([{ at: "rules[0].erasure", problem: "the pool has 5 usable connections for 6 shards, so photos stay whole" }]);
    const id = await w.photo();
    await w.settle();
    expect(await w.copies(id)).toHaveLength(2);
    expect(await w.state(id)).toBe("under");
    expect((await view(w, id)).reason).toBe("no_connection");
    const more = await w.bucket("c5", "primary");
    w.cons.push(more);
    await w.call(`/storage/pools/${w.pool.id}`, "PATCH", { connectionIds: w.cons.map((c) => c.id) });
    await w.settle();
    await whole(w, id);
    expect(await w.copies(id)).toEqual([]);
  });

  it("keeps a whole copy beside the shards when the rule says so", async () => {
    const w = await sharding(3, 2, 1);
    const [extra] = [await w.bucket("own", "primary")];
    const own = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "Own", connectionIds: [extra.id] }));
    await w.call(`/storage/policies/${w.policy.id}`, "PATCH", { rules: [{ ...w.rules[0]!, copies: [{ pool: own.id, count: 1 }] }] });
    const id = await w.photo();
    await w.settle();
    expect((await w.copies(id)).map((c) => c.connection_id)).toEqual([extra.id]);
    await whole(w, id, 3);
    expect(await view(w, id)).toMatchObject({ verified: 2, wanted: 2 });
    // The whole copy is made again from the shards when it is lost.
    w.buckets.get("own.test")!.objects.clear();
    await w.call("/storage/scrubs", "POST", {});
    await w.settle();
    // It, and its shards.
    expect(await w.copies(id)).toHaveLength(1);
    expect((await w.vouched()).get(id)).toBe(2);
  });
});

describe("no longer as shards", () => {
  it("a changed rule makes the photo whole again before its shards go", async () => {
    const w = await sharding();
    const id = await w.photo();
    await w.settle();
    await w.call(`/storage/policies/${w.policy.id}`, "PATCH", { rules: [{ match: { any: true }, copies: [{ pool: w.pool.id, count: 2 }] }] });
    await w.settle();
    expect((await w.vouched()).get(id)).toBe(2);
    expect(await w.shards(id)).toEqual([]);
    expect(await w.rows("SELECT * FROM photos_erasure")).toEqual([]);
    expect(await view(w, id)).toEqual({ verified: 2, wanted: 2 });
    expect(w.files().reduce((n, x) => n + x, 0)).toBe(2);
    expect(await w.waiting()).toEqual([]);
  });

  it("a deleted photo's shards go to the trash, where they could still be joined, and a replaced file is cut anew", async () => {
    const w = await sharding();
    const [x, y] = [await w.photo({ "x-pixelroll-filename": "Beach.jpg" }), await w.photo()];
    await w.settle();
    const res = await w.photos(`/assets/${y}/original`, { method: "PUT", body: new TextEncoder().encode("another file altogether"), headers: { "content-type": "image/jpeg" } });
    expect(res.status).toBe(200);
    await w.post("/assets:trash", { assetIds: [x] });
    await w.post("/assets:delete", { assetIds: [x] });
    await w.settled();
    await w.settle();
    await whole(w, y);
    expect(await w.read(y)).toEqual([200, "another file altogether"]);
    const trash = w.cons.flatMap((c) => w.on(c.label).filter((k) => k.includes("/trash/")));
    expect(trash.filter((k) => /Beach\.jpg-[0-9A-Z]{8}\.[1-6]of6$/.test(k))).toHaveLength(6);
    expect(await w.shards(x)).toEqual([]);
    expect(await w.rows("SELECT asset_id FROM photos_erasure")).toEqual([{ asset_id: y }]);
    pass(8 * DAY);
    await w.settle();
    expect(w.files().reduce((n, f) => n + f, 0)).toBe(6);
  });
});

it("a connection with shards is not removed before they are elsewhere, and a file that is a shard is not moved by hand", async () => {
  const w = await sharding(7);
  const id = await w.photo();
  await w.settle();
  pass(2 * 60_000);
  const [first] = await w.shards(id);
  expect(await errorCode(await w.call(`/storage/connections/${first!.connection_id}`, "DELETE"))).toEqual([409, "not_drained"]);
  await w.call(`/storage/connections/${first!.connection_id}/drain`, "POST");
  await w.settle();
  await whole(w, id);
  expect((await w.shards(id)).map((r) => r.connection_id)).not.toContain(first!.connection_id);
  expect((await w.call(`/storage/connections/${first!.connection_id}`, "DELETE")).status).toBe(200);
});

it("rules for shards are checked, and a dry run says where they would go", async () => {
  const w = await sharding(6);
  const save = (rule: Record<string, unknown>) => w.call("/storage/policies", "POST", { name: "X", rules: [{ match: { any: true }, copies: [], ...rule }] });
  for (const erasure of [{ k: 4, m: 2 }, { pool: w.pool.id, k: 1, m: 2 }, { pool: w.pool.id, k: 4, m: 0 }, { pool: w.pool.id, k: 20, m: 11 }, { pool: w.pool.id, k: 4, m: 2, n: 1 }, "4+2", null]) expect(await errorCode(await save({ erasure }))).toEqual([400, "policy_invalid"]);
  expect(await errorCode(await w.call("/storage/policies", "POST", { name: "X", rules: [{ match: { kind: "thumbnail" }, copies: [], erasure: { pool: w.pool.id, k: 4, m: 2 } }] }))).toEqual([400, "policy_invalid"]);
  await w.photo();
  const dry = await data<PolicyDryRun>(await w.call(`/storage/policies/${w.policy.id}:dry-run`, "POST", {}));
  expect(dry.assets[0]!.targets).toEqual([]);
  expect(new Set(dry.assets[0]!.shards).size).toBe(6);
  expect(dry).toMatchObject({ underReplicated: 0 });
  expect(Object.values(dry.byConnection)).toEqual([1, 1, 1, 1, 1, 1]);
  // Six buckets with two providers: one of them gone takes more than two shards.
  for (const [i, c] of w.cons.entries()) await w.patch(c, { failureDomain: { provider: i < 3 ? "x" : "y" } });
  const [p] = await data<StoragePolicy[]>(await w.call("/storage/policies"));
  expect(p!.warnings).toEqual([{ at: "rules[0].erasure", problem: "3 shards would be with one provider, and only 2 may be lost" }]);
});

describe("shards that cannot all be placed", () => {
  const lose = async (w: World, id: string, table: "photos_replica" | "photos_shard", row: { id: string; connection_id: string; path: string }, name?: string) => {
    w.buckets.get(`${name ?? w.nameOf(row.connection_id)}.test`)!.objects.delete(row.path);
    await w.rows(`UPDATE ${table} SET state = 'missing' WHERE id = ? RETURNING id`, row.id);
    await w.rows("INSERT INTO photos_repair (tenant_id, asset_id, library_id, risk, reason, updated_at) VALUES (?, ?, ?, 1, 'check', 0) ON CONFLICT DO UPDATE SET not_before = 0 RETURNING asset_id", w.tenantId, id, w.libraryId);
  };
  const again = (w: World) => w.patch(w.cons[0]!, { failureDomain: { location: crypto.randomUUID().slice(0, 8) } });
  const good = (rows: { state: string }[]) => rows.filter((r) => r.state === "ok");

  it("keep the photo whole on two connections, also when one of those is lost, and when one is emptied", async () => {
    const w = await sharding(3, 4, 2);
    const id = await w.photo();
    await w.settle();
    expect(good(await w.copies(id))).toHaveLength(2);
    await lose(w, id, "photos_replica", (await w.copies(id))[0]!);
    await again(w);
    await w.settleFor(2);
    expect(good(await w.copies(id))).toHaveLength(2);
    const from = (await w.copies(id))[0]!.connection_id;
    await w.call(`/storage/connections/${from}/drain`, "POST");
    await w.settleFor(3);
    const left = await w.copies(id);
    expect(good(left)).toHaveLength(2);
    expect(left.map((c) => c.connection_id)).not.toContain(from);
    expect((await data<StorageConnectionDetail>(await w.call(`/storage/connections/${from}`))).copies).toBe(0);
    // With room for all six, it is cut, and only then are the whole copies gone.
    await w.patch(w.cons.find((c) => c.id === from)!, { state: "active" });
    for (const n of ["x", "y", "z"]) w.cons.push(await w.bucket(n, "primary"));
    await w.call(`/storage/pools/${w.pool.id}`, "PATCH", { connectionIds: w.cons.map((c) => c.id) });
    await w.settleFor(8);
    await whole(w, id);
    expect(await w.copies(id)).toEqual([]);
  });

  it("are repaired while the whole copy the rule asks for has nowhere to go", async () => {
    const w = await sharding(4, 2, 1);
    const own = await w.bucket("own", "primary");
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "Own", connectionIds: [own.id] }));
    await w.call(`/storage/policies/${w.policy.id}`, "PATCH", { rules: [{ ...w.rules[0]!, copies: [{ pool: pool.id, count: 1 }] }] });
    const id = await w.photo();
    await w.settle();
    expect([(await w.copies(id)).length, (await w.shards(id)).length]).toEqual([1, 3]);
    await lose(w, id, "photos_replica", (await w.copies(id))[0]!, "own");
    await w.patch(own, { capBytes: 1 });
    await w.settleFor(1);
    await lose(w, id, "photos_shard", (await w.shards(id))[0]!);
    await again(w);
    await w.settleFor(8);
    expect(good(await w.shards(id))).toHaveLength(3);
    expect((await w.read(id))[0]).toBe(200);
  });

  it("are cut anew when the rule is changed to one that fits", async () => {
    const w = await sharding(5, 4, 2);
    const id = await w.photo();
    await w.settle();
    expect(good(await w.copies(id))).toHaveLength(2);
    await w.call(`/storage/policies/${w.policy.id}`, "PATCH", { rules: [{ ...w.rules[0]!, erasure: { pool: w.pool.id, k: 3, m: 2 } }] });
    await w.settleFor(8);
    await whole(w, id, 5);
    expect(await w.copies(id)).toEqual([]);
    expect(await w.waiting()).toEqual([]);
    expect((await w.read(id))[0]).toBe(200);
  });

  it("are counted when the write of one was cut off", async () => {
    const w = await sharding(3, 2, 1);
    await w.photo();
    let cut = false;
    w.hook.before = (_host, method, key) => {
      if (method !== "PUT" || !key.includes("/shards/") || cut) return;
      cut = true;
      w.hook.after = () => {
        w.hook.after = undefined;
        throw new TypeError("cut");
      };
    };
    await w.settleFor(3);
    expect(cut).toBe(true);
    for (const c of w.cons) expect((await w.connection(c.id)).usedBytes).toBe(w.on(c.label).reduce((n, k) => n + w.buckets.get(`${c.label}.test`)!.objects.get(k)!.body.byteLength, 0));
  });
});

it("a photo kept as shards that somebody wants rid of leaves none, on any service", async () => {
  const w = await sharding(4, 2, 1);
  const [id, stays] = [await w.photo(), await w.photo()];
  await w.settle();
  expect((await w.shards(id)).length).toBe(3);
  // One was thought to be missing; its file is there.
  await w.rows("UPDATE photos_shard SET state = 'missing' WHERE id = ? RETURNING id", (await w.shards(id))[0]!.id);
  await w.post("/assets:trash", { assetIds: [id] });
  expect(await w.post("/assets:delete", { assetIds: [id], deleteFilesNow: true })).toEqual({ changed: [id], refused: [] });
  await w.settled();
  await w.settle();
  expect(w.cons.flatMap((c) => w.on(c.label)).filter((k) => k.includes(id) || k.includes("trash"))).toEqual([]);
  expect(await w.rows("SELECT * FROM photos_trash_file")).toEqual([]);
  expect((await w.shards(stays)).map((r) => r.state)).toEqual(["ok", "ok", "ok"]);
});

it("a pool that is only for shards is in use: it is not removed, and what is added to it is put to use", async () => {
  const w = await sharding(3, 2, 1);
  const res = await w.call(`/storage/pools/${w.pool.id}`, "DELETE");
  expect(((await res.clone().json()) as { error: { details: unknown } }).error.details).toEqual({ policies: [{ id: w.policy.id, name: "Shards" }] });
  expect(await errorCode(res)).toEqual([409, "pool_in_use"]);
  // Too few connections for its shards, until one is added.
  expect((await w.call(`/storage/pools/${w.pool.id}`, "PATCH", { connectionIds: w.cons.slice(0, 2).map((c) => c.id) })).status).toBe(200);
  const id = await w.photo();
  await w.run();
  await w.settle();
  expect(await w.shards(id)).toHaveLength(2);
  expect((await w.call(`/storage/pools/${w.pool.id}`, "PATCH", { connectionIds: w.cons.map((c) => c.id) })).status).toBe(200);
  await w.settle();
  expect((await w.shards(id)).map((s) => s.state)).toEqual(["ok", "ok", "ok"]);
});
