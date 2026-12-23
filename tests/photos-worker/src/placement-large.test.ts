import { createHash } from "node:crypto";
import type { PhotoUpload, StartedUpload, StorageConnection, UploadLinks } from "@saas/contracts/photos";
import type { StoragePool } from "@saas/contracts/placement";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { TransferQueue } from "@storage-hub-worker/transfer-queue";
import { data, pass, restoreGlobals } from "./hub-world";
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
  return { ...w, start, send, complete, ledger, work, sha256s };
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
