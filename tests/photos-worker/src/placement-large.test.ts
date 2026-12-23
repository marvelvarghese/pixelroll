import { createHash } from "node:crypto";
import type { PhotoUpload, StartedUpload, StorageConnection, UploadLinks } from "@saas/contracts/photos";
import type { StoragePool } from "@saas/contracts/placement";
import { contextForTenant } from "@saas/photos-db";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { groupsFor, layoutOf, MAX_ERASURE_BYTES, place } from "@storage-hub-worker/placement";
import { removeCopy } from "@storage-hub-worker/removal";
import type { CopyRow } from "@storage-hub-worker/survey";
import { TransferQueue } from "@storage-hub-worker/transfer-queue";
import { data, errorCode, pass, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

// Large files and placement together: the upload goes where the library's policy
// says, the keeper makes the other copies, and each byte is counted once.

const MIB = 1024 * 1024;
const usual = TransferQueue.largeFrom;
const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  TransferQueue.largeFrom = usual;
  console.warn = realWarn;
  restoreGlobals();
});

const body = sampleBytes(17 * MIB, 71);
const hash = (algo: "sha1" | "sha256", b: Uint8Array) => createHash(algo).update(b).digest("hex");

async function world() {
  const w = await placementWorld();
  const start = async (over: Record<string, unknown> = {}) => {
    const s = await w.post<StartedUpload>(`/libraries/${w.libraryId}/uploads`, { filename: "long.mov", type: "video/quicktime", sizeBytes: body.byteLength, checksum: hash("sha1", body), takenAt: "2026-07-01T10:00:00Z", ...over });
    if (s.duplicate) throw new Error("a duplicate");
    return s.upload;
  };
  /** Straight to the bucket, as a browser does. */
  const send = async (u: PhotoUpload) => {
    const { parts, partBytes } = (await w.post<UploadLinks>(`/uploads/${u.id}/links`, { parts: [1, 2] })) as Extract<UploadLinks, { kind: "parts" }> & { partBytes?: number };
    const size = partBytes ?? u.partBytes;
    for (const { n, url } of parts) expect((await fetch(url, { method: "PUT", body: body.slice((n - 1) * size, n * size) })).status).toBe(200);
  };
  const complete = async (u: PhotoUpload) => data<PhotoUpload>(await w.photos(`/uploads/${u.id}:complete`, { method: "POST", body: JSON.stringify({ checksum: hash("sha1", body) }), headers: { "content-type": "application/json" } }));
  const ledger = () => {
    const all = [...[...w.ledgers.all.values()][0]!.storage.data];
    return {
      used: (c: StorageConnection) => (all.find(([k]) => k === `con:${c.id}`)?.[1] as { usedBytes?: number } | undefined)?.usedBytes ?? 0,
      reserved: all.filter(([k]) => k.startsWith("rsv:")).length,
    };
  };
  /** What the queue does over an hour, looking in on large copies as it does. */
  const work = async () => {
    for (let i = 0; i < 12; i++) (await w.settle(), pass(5 * 60_000));
  };
  const sha256s = (id: string) => w.rows<{ connection_id: string; sha256: string | null; state: string }>("SELECT connection_id, sha256, state FROM photos_replica WHERE asset_id = ? ORDER BY connection_id", id);
  /** As where the provider says a SHA-1 of its own (Drive, OneDrive): that proved the file, and nobody read it. */
  const unread = (id: string) => w.rows("UPDATE photos_replica SET sha256 = NULL WHERE asset_id = ? RETURNING id", id);
  return { ...w, start, send, complete, ledger, work, sha256s, unread };
}

it.each([["in one alarm", usual], ["over many", MIB]])("puts a large upload where the policy says, and the keeper makes the other copy, %s", async (_n, from) => {
  TransferQueue.largeFrom = from;
  const w = await world();
  const [r2, nas, gd] = [await w.bucket("r2", "primary"), await w.bucket("nas", "spare"), await w.bucket("gd", "spare")];
  const pool = async (name: string, c: StorageConnection) => (await data<StoragePool>(await w.call("/storage/pools", "POST", { name, connectionIds: [c.id] }))).id;
  const [films, safe, rest] = [await pool("Films", nas), await pool("Safe", gd), await pool("Rest", r2)];
  const rules = [{ match: { kind: "video" }, copies: [{ pool: films, count: 1 }, { pool: safe, count: 1 }] }, { match: { any: true }, copies: [{ pool: rest, count: 1 }] }];
  expect((await w.call("/storage/policies", "POST", { name: "P", rules, isDefault: true })).status).toBe(201);

  const u = await w.start();
  expect(w.ledger().reserved).toBe(1);
  await w.send(u);
  const done = await w.complete(u);
  expect(done).toMatchObject({ state: "done", asset: { replicaState: "last_copy", copies: { verified: 1, wanted: 2 } } });
  const id = done.asset!.id;
  await w.unread(id);
  expect([w.ledger().used(nas), w.ledger().used(gd), w.ledger().reserved]).toEqual([body.byteLength, 0, 0]);
  expect(await w.waiting()).toMatchObject([{ asset_id: id, held: 1, missing: 1 }]);

  await w.run();
  await w.work();
  // Proven against the SHA-1 the photo was uploaded with: only then is the SHA-256 written down.
  const copies = await w.sha256s(id);
  expect(copies.map((c) => [c.connection_id, c.state]).sort()).toEqual([[nas.id, "ok"], [gd.id, "ok"]].sort());
  expect(copies.find((c) => c.connection_id === gd.id)!.sha256).toBe(hash("sha256", body));
  expect([await w.state(id), await w.waiting()]).toEqual(["ok", []]);
  // Each file once, what was made from the video included: just what the rows say.
  const inRows = async (c: StorageConnection) => (await w.rows<{ n: number }>("SELECT coalesce(sum(size_bytes), 0) AS n FROM photos_replica WHERE connection_id = ?", c.id))[0]!.n;
  const counted = [await inRows(gd), await inRows(nas), 0];
  expect(counted[0]).toBeGreaterThanOrEqual(body.byteLength);
  expect([w.ledger().used(gd), w.ledger().used(nas), w.ledger().used(r2)]).toEqual(counted);
  expect(w.ledger().reserved).toBe(0);
  expect(w.originals("gd").map((k) => hash("sha256", w.buckets.get("gd.test")!.objects.get(k)!.body))).toEqual([hash("sha256", body)]);
  // The regular recount, from the rows, finds nothing to put right.
  pass(8 * 24 * 60 * 60_000);
  await w.settleFor(2);
  expect([w.ledger().used(gd), w.ledger().used(nas), w.ledger().used(r2)]).toEqual(counted);
});

it.each([["in one alarm", usual], ["over many", MIB]])("makes no copy from a file that is no longer what was uploaded, %s", async (_n, from) => {
  TransferQueue.largeFrom = from;
  const w = await world();
  const r2 = await w.bucket("r2", "primary");
  await w.bucket("b2", "backup");
  const u = await w.start();
  await w.send(u);
  const { asset } = await w.complete(u);
  await w.unread(asset!.id);
  // The provider goes on saying the same of it.
  const [key] = w.originals("r2");
  const o = w.buckets.get("r2.test")!.objects.get(key!)!;
  const bad = new Uint8Array(o.body);
  bad[5] = (bad[5]! + 1) % 256;
  w.buckets.get("r2.test")!.objects.set(key!, { ...o, body: bad });
  await w.work();
  expect(w.originals("b2")).toEqual([]);
  expect(await w.copies(asset!.id)).toMatchObject([{ connection_id: r2.id, state: "suspect" }]);
  expect(w.ledger().reserved).toBe(0);
});

it("takes a large copy away again when its photo was deleted for good meanwhile, and gives its space back", async () => {
  TransferQueue.largeFrom = MIB;
  const w = await world();
  await w.bucket("r2", "primary");
  const b2 = await w.bucket("b2", "backup");
  const u = await w.start();
  await w.send(u);
  const { asset } = await w.complete(u);
  await w.settle();
  expect([w.ledger().reserved, w.uploads.all.size]).toEqual([1, 2]);
  await w.post("/assets:trash", { assetIds: [asset!.id] });
  await w.post("/assets:delete", { assetIds: [asset!.id] });
  await w.work();
  expect([w.originals("b2"), w.ledger().used(b2), w.ledger().reserved, w.buckets.get("b2.test")!.uploads.size]).toEqual([[], 0, 0, 0]);
  // The one copy it had waits in the storage's trash.
  expect(w.on("r2").filter((k) => k.includes(".photos/trash/"))).toHaveLength(1);
});

it("gives the space back when an upload is given up, and passes over a storage without room", async () => {
  const w = await world();
  const small = await w.bucket("r2", "primary", { capBytes: 10 * MIB });
  const nas = await w.bucket("nas", "spare");
  const u = await w.start();
  await w.send(u);
  expect((await w.photos(`/uploads/${u.id}`, { method: "DELETE" })).status).toBe(200);
  expect([w.ledger().used(small), w.ledger().used(nas), w.ledger().reserved, w.originals("nas")]).toEqual([0, 0, 0, []]);
});

describe("a large upload that is to be kept as shards", () => {
  const sharded = async () => {
    const w = await world();
    const cons = [];
    for (const name of ["a", "b", "c", "d"]) cons.push(await w.bucket(name, "primary"));
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
    expect((await w.call("/storage/policies", "POST", { name: "P", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] })).status).toBe(201);
    return { ...w, cons };
  };

  it("is whole in one place first, then in two, then cut, and reads as it was sent", async () => {
    const w = await sharded();
    const u = await w.start();
    await w.send(u);
    const { asset } = await w.complete(u);
    await w.unread(asset!.id);
    expect(await w.waiting()).toMatchObject([{ held: 1, missing: 1 }]);
    await w.run();
    await w.work();
    expect(await w.copies(asset!.id)).toEqual([]);
    const shards = await w.rows<{ shard_index: number; state: string }>("SELECT shard_index, state FROM photos_shard WHERE asset_id = ? ORDER BY shard_index", asset!.id);
    expect(shards).toEqual([0, 1, 2].map((i) => ({ shard_index: i, state: "ok" })));
    expect(await w.rows("SELECT sha256, checksum_sha1 FROM photos_erasure")).toEqual([{ sha256: hash("sha256", body), checksum_sha1: hash("sha1", body) }]);
    const res = await w.photos(`/assets/${asset!.id}/original`);
    expect(hash("sha256", new Uint8Array(await res.arrayBuffer()))).toBe(hash("sha256", body));
    for (const c of w.cons) expect(w.ledger().used(c)).toBe((await w.rows<{ n: number }>("SELECT (SELECT coalesce(sum(size_bytes), 0) FROM photos_shard WHERE connection_id = ?1) + (SELECT coalesce(sum(size_bytes), 0) FROM photos_replica WHERE connection_id = ?1) AS n", c.id))[0]!.n);
    expect(w.ledger().reserved).toBe(0);
  });

  it("is not cut from a copy that is no longer what was uploaded", async () => {
    const w = await sharded();
    const u = await w.start();
    await w.send(u);
    const { asset } = await w.complete(u);
    await w.unread(asset!.id);
    for (const b of w.buckets.values()) for (const [k, o] of b.objects) {
      const bad = new Uint8Array(o.body);
      bad[9] = (bad[9]! + 1) % 256;
      b.objects.set(k, { ...o, body: bad });
    }
    await w.work();
    expect(await w.rows("SELECT asset_id FROM photos_erasure")).toEqual([]);
    expect(await w.copies(asset!.id)).toMatchObject([{ state: "suspect" }]);
  });
});

it("sees damage in a copy nobody had read, and writes its SHA-256 down when there is none", async () => {
  const w = await world();
  const r2 = await w.bucket("r2", "primary");
  await w.bucket("b2", "backup");
  const u = await w.start();
  await w.send(u);
  const id = (await w.complete(u)).asset!.id;
  await w.run();
  await w.work();
  await w.unread(id);
  const scrub = async () => {
    expect((await w.call("/storage/scrubs", "POST", { read: true })).status).toBe(202);
    await w.work();
  };
  await scrub();
  expect((await w.sha256s(id)).map((c) => [c.state, c.sha256])).toEqual([["ok", hash("sha256", body)], ["ok", hash("sha256", body)]]);
  await w.unread(id);
  const [key] = w.originals("r2");
  const o = w.buckets.get("r2.test")!.objects.get(key!)!;
  const bad = new Uint8Array(o.body);
  bad[5] = (bad[5]! + 1) % 256;
  w.buckets.get("r2.test")!.objects.set(key!, { ...o, body: bad });
  await scrub();
  // Found, and made good from the other.
  const now = await w.copies(id);
  expect(now.map((c) => c.state)).toEqual(["ok", "ok"]);
  const mended = now.find((c) => c.connection_id === r2.id)!;
  expect([mended.path === key, hash("sha256", w.buckets.get("r2.test")!.objects.get(mended.path)!.body)]).toEqual([false, hash("sha256", body)]);
});

describe("an encrypted library", () => {
  const seal = (w: { env: Record<string, unknown>; libraryId: string; tenantId: string }) =>
    (w.env.DB_CONTROL as D1Database).prepare("INSERT INTO photos_library_encryption (library_id, tenant_id, key_id, key_check, kdf, wrapped_key, created_by, created_at, updated_at) VALUES (?, ?, '0123456789abcdef', '00112233445566778899aabbccddeeff', '{}', 'x', 'usr_owner', 1, 1)").bind(w.libraryId, w.tenantId).run();

  it("takes no large file as it is: not from a client, not by the resumable draft, not from a camera folder", async () => {
    const w = await world();
    const r2 = await w.bucket("r2", "primary");
    await seal(w);
    const start = await w.photos(`/libraries/${w.libraryId}/uploads`, { method: "POST", body: JSON.stringify({ filename: "a.mov", sizeBytes: 5 }) });
    expect(await errorCode(start)).toEqual([409, "encryption_required"]);
    const draft = await w.photos(`/libraries/${w.libraryId}/assets`, { method: "POST", headers: { "upload-complete": "?0", "upload-length": "5", "content-length": "0", "content-type": "video/quicktime", "x-pixelroll-filename": "a.mov" } });
    expect(await errorCode(draft)).toEqual([409, "encryption_required"]);
    const folder = await w.photos("/camera-folders", { method: "POST", body: JSON.stringify({ connectionId: r2.id, folder: "Camera", libraryId: w.libraryId }) });
    expect(await errorCode(folder)).toEqual([409, "encryption_required"]);
    expect([w.ledger().reserved, w.uploads.all.size]).toEqual([0, 0]);
  });

  it("keeps nothing of one that was on its way when it became encrypted, and its space is given back", async () => {
    const w = await world();
    const r2 = await w.bucket("r2", "primary");
    const u = await w.start();
    await w.send(u);
    await seal(w);
    expect((await w.photos(`/uploads/${u.id}:complete`, { method: "POST", body: JSON.stringify({ checksum: hash("sha1", body) }), headers: { "content-type": "application/json" } })).status).toBe(422);
    expect(await w.json<PhotoUpload>(`/uploads/${u.id}`)).toMatchObject({ state: "failed", error: { code: "encryption_required" } });
    await w.settle();
    expect(await w.rows("SELECT id FROM photos_asset UNION ALL SELECT id FROM photos_replica UNION ALL SELECT id FROM photos_trash_file UNION ALL SELECT id FROM photos_file_delete")).toEqual([]);
    expect([w.on("r2"), w.ledger().used(r2), w.ledger().reserved]).toEqual([[], 0, 0]);
  });
});

it("keeps a file too large to be cut whole, twice where its rule asks for shards alone", async () => {
  const conns = ["a", "b", "c"].map((id) => ({ id, role: "primary" as const, state: "active" as const, mode: "rw" as const, breaker: "closed" as const, priority: 0, capBytes: null, usedBytes: 0, failureDomain: { provider: id } }));
  const pools = new Map([["p", { id: "p", strategy: "rendezvous" as const, members: ["a", "b", "c"] }], ["q", { id: "q", strategy: "rendezvous" as const, members: ["a"] }]]);
  const facts = (sizeBytes: number) => ({ kind: "video" as const, mime: "video/mp4", sizeBytes, takenAt: 0, ownerId: "usr_owner", favourite: false, albumIds: [] });
  const by = (copies: { pool: string; count: number }[], sizeBytes: number) => groupsFor({ rules: [{ match: { any: true }, copies, erasure: { pool: "p", k: 2, m: 1 } }] }, facts(sizeBytes), pools, conns, 0);
  expect(by([], MAX_ERASURE_BYTES)).toMatchObject({ groups: [], erasure: { k: 2 } });
  const whole = by([], MAX_ERASURE_BYTES + 1);
  expect([whole.erasure, place("ast_1", MAX_ERASURE_BYTES + 1, conns, whole.groups, whole.spread)]).toMatchObject([undefined, { wanted: 2, targets: [expect.any(String), expect.any(String)] }]);
  expect(by([{ pool: "q", count: 1 }], MAX_ERASURE_BYTES + 1)).toMatchObject({ groups: [{ pool: "q", count: 1 }] });
});

it.each([["none at all", ""], ["another than before", '"0123456789abcdef0123456789abcdef"']])("keeps a good copy of a file too large to read when the other's storage gives a checksum of %s", async (_n, etag) => {
  const w = await world();
  const r2 = await w.bucket("r2", "primary");
  const b2 = await w.bucket("b2", "backup");
  const id = await w.photo();
  await w.settle();
  expect(await w.copies(id)).toHaveLength(2);
  const size = 5 * 1024 ** 3;
  await w.rows("UPDATE photos_replica SET size_bytes = ? WHERE asset_id = ? RETURNING id", size, id);
  await w.rows("UPDATE photos_asset SET size_bytes = ? WHERE id = ? RETURNING id", size, id);
  const gone: string[] = [];
  // Both are the right size; the one on b2 has other bytes, and its storage does not say so.
  w.hook.before = (host, method, key) => {
    if (key.includes(".pixelroll/")) return;
    if (method === "DELETE") return void gone.push(host);
    const o = w.buckets.get(host)!.objects.get(key.replace(/^photos\//, ""));
    if (method !== "HEAD" || !o) return;
    const says = host === "b2.test" ? etag : `"${o.etag}"`;
    return new Response(null, { headers: { "content-length": String(size), ...(says ? { etag: says } : {}) } });
  };
  await w.patch(b2, { role: "primary" });
  expect((await w.call(`/storage/connections/${r2.id}/drain`, "POST")).status).toBeLessThan(300);
  await w.settleFor(8);
  expect(gone).toEqual([]);
  expect(w.originals("r2")).toHaveLength(1);
  expect((await w.copies(id)).map((c) => [c.connection_id, c.state]).sort()).toEqual([[r2.id, "ok"], [b2.id, "ok"]].sort());
});

it("lets large copies hold up no others: a few at a time, apart from the small ones", async () => {
  const w = await world();
  await w.bucket("r2", "primary");
  const large: string[] = [];
  for (let i = 0; i < 9; i++) large.push(await w.add(new TextEncoder().encode(`a much longer photo, number ${i}`), "image/jpeg"));
  const small: string[] = [];
  for (let i = 0; i < 5; i++) small.push(await w.photo());
  TransferQueue.largeFrom = 20;
  const b2 = await w.bucket("b2", "backup");
  const here = async (ids: string[]) => (await Promise.all(ids.map((id) => w.copies(id)))).filter((c) => c.some((x) => x.connection_id === b2.id)).length;
  const going = async () => (await (w.env.DB_CONTROL as D1Database).prepare("SELECT count(*) AS n FROM storage_transfer t JOIN storage_transfer_file f ON f.transfer_id = t.id WHERE t.state IN ('queued', 'running') AND f.size_bytes > 20").first<{ n: number }>())!.n;
  await w.settle();
  // Each of these is a last copy, so the two extra places are taken too.
  expect([await here(small), await here(large), await going()]).toEqual([5, 0, 8]);
  for (let i = 0; i < 30 && (await here(large)) < 9; i++) {
    pass(5 * 60_000);
    await w.settle();
    expect(await going()).toBeLessThanOrEqual(8);
  }
  expect(await here(large)).toBe(9);
  expect(w.ledger().reserved).toBe(0);
});

it("leaves a file to the trash when its photo was deleted before the upload had let go of it", async () => {
  const w = await world();
  const r2 = await w.bucket("r2", "primary");
  const sessions = w.env.UPLOAD_SESSION as { get: (n: string) => { fetch: (u: string, i?: RequestInit) => Promise<Response> } };
  const get = sessions.get;
  let name = "";
  sessions.get = (n) => {
    name = n;
    const stub = get(n);
    return { fetch: async (u, i) => (String(i?.body).includes('"forget"') ? Promise.reject(new Error("no answer")) : stub.fetch(u, i)) };
  };
  const u = await w.start();
  await w.send(u);
  await w.photos(`/uploads/${u.id}:complete`, { method: "POST", body: JSON.stringify({ checksum: hash("sha1", body) }), headers: { "content-type": "application/json" } }).catch(() => undefined);
  const [{ id }] = (await w.rows<{ id: string }>("SELECT id FROM photos_asset")) as [{ id: string }];
  await w.post("/assets:trash", { assetIds: [id] });
  await w.post("/assets:delete", { assetIds: [id] });
  expect(await w.rows("SELECT state FROM photos_trash_file")).toHaveLength(1);
  await sessions.get(name).fetch("https://upload-session.internal/", { method: "POST", body: JSON.stringify({ op: "drop" }) });
  expect(w.on("r2").filter((k) => k.endsWith(".mov"))).toHaveLength(1);
  expect(w.ledger().reserved).toBe(0);
  // It has its days, and then goes, and its bytes with it.
  await w.settle();
  pass(8 * 24 * 60 * 60_000);
  await w.settle();
  expect([w.on("r2").filter((k) => k.endsWith(".mov")), w.ledger().used(r2)]).toEqual([[], 0]);
});

it("does not count the room of large copies that are put off", async () => {
  const w = await placementWorld();
  await w.bucket("r2", "primary");
  for (let i = 0; i < 70; i++) await w.add(new TextEncoder().encode(`${"long ".repeat(200)}${i}`), "image/jpeg");
  const small: string[] = [];
  for (let i = 0; i < 5; i++) small.push(await w.photo());
  TransferQueue.largeFrom = 900;
  const b2 = await w.bucket("b2", "backup", { capBytes: 20_000 });
  await w.settle();
  for (const id of small) expect((await w.copies(id)).map((c) => c.connection_id)).toContain(b2.id);
});

it.each([true, false])("reads a photo's shards before a whole copy goes, when the other whole copy does not answer (%s)", async (down) => {
  const w = await placementWorld();
  const cons: StorageConnection[] = [];
  for (const name of ["a", "b", "c"]) cons.push(await w.bucket(name, "primary"));
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
  expect((await w.call("/storage/policies", "POST", { name: "P", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] })).status).toBe(201);
  const id = await w.photo();
  await w.settle();
  const shards = await w.rows<{ path: string; connection_id: string }>("SELECT path, connection_id FROM photos_shard WHERE asset_id = ? AND state = 'ok'", id);
  expect(shards).toHaveLength(3);
  // Two whole copies are left over, one of them on storage that says nothing; and a shard is rotten under the checksum it had.
  const file = new Uint8Array(await (await w.photos(`/assets/${id}/original`)).arrayBuffer());
  const [e, f] = [await w.bucket("e", "backup"), await w.bucket("f", "backup")];
  const etag = createHash("md5").update(file).digest("hex");
  for (const [name, c] of [["e", e], ["f", f]] as const) {
    w.buckets.get(`${name}.test`)!.objects.set(`${name}.jpg`, { body: file, etag, meta: {}, at: 1 } as never);
    await w.rows("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, provider_checksum, checksum_kind, sha256, size_bytes, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'etag', ?, ?, 'ok', 1) RETURNING id", `rep_${name}`, w.tenantId, id, c.id, `${name}.jpg`, etag, hash("sha256", file), file.byteLength);
  }
  const at = cons.findIndex((c) => c.id === shards[0]!.connection_id);
  const store = w.buckets.get(`${"abc"[at]}.test`)!.objects;
  const o = store.get(shards[0]!.path)!;
  store.set(shards[0]!.path, { ...o, body: o.body.slice().reverse() });
  w.buckets.get("f.test")!.down = down;
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  const [row] = await w.rows<CopyRow>("SELECT * FROM photos_replica WHERE id = 'rep_e'");
  const out = await removeCopy(w.env as never, ctx, await layoutOf(w.env as never, ctx), row!, row!.size_bytes, { groups: [], spread: null, shards: { alone: true } }, "test");
  expect([out.done, w.buckets.get("e.test")!.objects.has("e.jpg")]).toEqual([!down, down]);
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

it("locks the copy of a large upload, and one made in its place until that same date", async () => {
  TransferQueue.largeFrom = MIB;
  const w = await world();
  for (const name of ["vault", "next"]) w.locks.add(name);
  const [own, vault, next] = [await w.bucket("own", "primary"), await w.bucket("vault", "backup"), await w.bucket("next", "backup")];
  const pool = async (name: string, c: StorageConnection) => (await data<StoragePool>(await w.call("/storage/pools", "POST", { name, connectionIds: [c.id] }))).id;
  const [a, b] = [await pool("Own", own), await pool("Vault", vault)];
  const lock = { pool: b, days: 30, mode: "governance" };
  expect((await w.call("/storage/policies", "POST", { name: "V", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: a, count: 1 }, { pool: b, count: 1 }], lock }] })).status).toBe(201);
  const u = await w.start();
  await w.send(u);
  const { id } = (await w.complete(u)).asset!;
  await w.unread(id);
  await w.work();
  const until = async (c: StorageConnection) => (await w.rows<{ locked_until: number | null }>("SELECT locked_until FROM photos_replica WHERE asset_id = ? AND connection_id = ? AND state = 'ok'", id, c.id))[0]?.locked_until;
  const first = await until(vault);
  expect(first! - Date.now()).toBeGreaterThan(29 * 86_400_000);
  expect((await w.call(`/storage/pools/${b}`, "PATCH", { connectionIds: [vault.id, next.id] })).status).toBe(200);
  pass(10 * 86_400_000);
  await w.call(`/storage/connections/${vault.id}/drain`, "POST");
  await w.work();
  expect([await until(own), await until(next)]).toEqual([null, first]);
  expect(await w.rows("SELECT locked_until FROM photos_asset_lock WHERE asset_id = ?", id)).toEqual([{ locked_until: first }]);
});
