import type { PhotoAsset, PhotoProof } from "@saas/contracts/photos";
import type { StoragePool } from "@saas/contracts/placement";
import { data, errorCode, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

// …/photos/assets:prove (PXN-13): somebody is about to delete the file on their
// phone on the strength of this answer. Each test is a way for it to be wrong.

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

async function world() {
  const w = await placementWorld();
  const [r2, b2] = [await w.bucket("r2", "primary"), await w.bucket("b2", "backup")];
  const id = await w.photo();
  await w.run();
  await w.settle();
  const ask = async (ids: string[], actor?: string) => (await w.post<{ proofs: PhotoProof[] }>("/assets:prove", { assetIds: ids }, actor)).proofs;
  const proof = async (actor?: string) => (await ask([id], actor))[0]!;
  const file = async (con: string, bucket: string) => {
    const at = (await w.copies(id)).find((c) => c.connection_id === con)!.path;
    return { objects: w.buckets.get(`${bucket}.test`)!.objects, at };
  };
  const sql = (q: string, ...p: unknown[]) => (w.env.DB_IDX_00 as D1Database).prepare(q).bind(...p).run();
  const states = async () => (await w.copies(id)).map((c) => c.state);
  return { ...w, r2, b2, id, ask, proof, file, states, sql };
}

describe("a photo is proven", () => {
  it("when every copy its rules ask for is at its provider, and nothing is written down for asking", async () => {
    const w = await world();
    const a = await w.json<PhotoAsset>(`/assets/${w.id}`);
    const sent = [...w.buckets.values()].map((b) => b.objects.size);
    expect(await w.proof()).toEqual({ assetId: w.id, at: expect.any(String), proven: true, copies: { good: 2, wanted: 2 }, libraryId: w.libraryId, sizeBytes: a.sizeBytes, checksum: a.checksum });
    expect([...w.buckets.values()].map((b) => b.objects.size)).toEqual(sent);
    expect(await w.waiting()).toEqual([]);
  });

  it("not when a copy is gone or another file, though the library still says it is fine", async () => {
    const w = await world();
    const { objects, at } = await w.file(w.b2.id, "b2");
    const kept = objects.get(at)!;
    objects.delete(at);
    expect((await w.json<PhotoAsset>(`/assets/${w.id}`)).copies).toEqual({ verified: 2, wanted: 2 });
    expect(await w.proof()).toMatchObject({ proven: false, why: "copies_missing", copies: { good: 1, wanted: 2 } });
    objects.set(at, { ...kept, body: new TextEncoder().encode("photo numbeR 1"), etag: "other" });
    expect(await w.proof()).toMatchObject({ proven: false, why: "copies_missing" });
    objects.set(at, kept);
    expect(await w.proof()).toMatchObject({ proven: true });
  });

  it("not when a provider does not answer: then nothing is known", async () => {
    const w = await world();
    for (const name of ["r2", "b2"]) {
      w.buckets.get(`${name}.test`)!.down = true;
      expect(await w.proof()).toMatchObject({ proven: false, why: "unreachable" });
      w.buckets.get(`${name}.test`)!.down = false;
    }
  });

  it("not when the rules ask for more since a moment ago, before anything has looked at the photo again", async () => {
    const w = await world();
    const c = await w.bucket("nas", "primary");
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: [w.r2.id, w.b2.id, c.id] }));
    expect(await w.proof()).toMatchObject({ proven: true });
    expect((await w.call("/storage/policies", "POST", { name: "Three", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: pool.id, count: 3 }] }] })).status).toBe(201);
    expect((await w.json<PhotoAsset>(`/assets/${w.id}`)).replicaState).toBe("ok");
    expect(await w.proof()).toMatchObject({ proven: false, why: "copies_missing", copies: { good: 2, wanted: 3 } });
    await w.settle();
    expect(await w.proof()).toMatchObject({ proven: true, copies: { good: 3, wanted: 3 } });
  });

  it("not when it is in the trash", async () => {
    const w = await world();
    await w.post("/assets:trash", { assetIds: [w.id] });
    expect(await w.proof()).toMatchObject({ proven: false, why: "trashed" });
    await w.post("/assets:restore", { assetIds: [w.id] });
    expect(await w.proof()).toMatchObject({ proven: true });
  });

  it("only to somebody whose library it is in", async () => {
    const w = await world();
    expect(await w.ask([w.id], "usr_admin")).toEqual([]);
    const album = await w.post<{ id: string }>("/albums", { name: "Shared", assetIds: [w.id] });
    await w.json(`/albums/${album.id}/members/usr_admin`, { method: "PUT", body: JSON.stringify({ role: "viewer" }) });
    expect(await w.ask([w.id], "usr_admin")).toEqual([]);
    await w.share("usr_admin", "viewer");
    expect(await w.proof("usr_admin")).toMatchObject({ proven: true });
  });

  it("each by itself, up to twenty at once", async () => {
    const w = await world();
    const other = await w.photo();
    await w.run();
    await w.settle();
    const { objects, at } = await w.file(w.r2.id, "r2");
    objects.delete(at);
    const gone = `ast_${"0".repeat(26)}`;
    expect(new Map((await w.ask([w.id, other, gone])).map((p) => [p.assetId, [p.proven, p.why]]))).toEqual(new Map([[w.id, [false, "copies_missing"]], [other, [true, undefined]]]));
    for (const assetIds of [[], Array.from({ length: 21 }, (_, i) => `ast_${String(i).padStart(26, "0")}`), "x", ["ast_1"]]) expect(await errorCode(await w.photos("/assets:prove", { method: "POST", body: JSON.stringify({ assetIds }) }))).toEqual([400, "validation_failed"]);
  });

  it("counts no copy that is on its way, doubtful or leaving, whatever is at the provider", async () => {
    const w = await world();
    for (const state of ["pending", "suspect", "missing", "draining", "trashed"]) {
      await w.sql("UPDATE photos_replica SET state = ? WHERE asset_id = ? AND connection_id = ?", state, w.id, w.b2.id);
      expect([state, await w.proof()]).toEqual([state, expect.objectContaining({ proven: false, why: "copies_missing" })]);
    }
    await w.sql("UPDATE photos_replica SET state = 'ok' WHERE asset_id = ?", w.id);
    expect(await w.proof()).toMatchObject({ proven: true });
  });

  it("without a checksum of the provider's, by reading the copy now; one that is too large is not read, and not proven", async () => {
    const w = await world();
    await w.sql("UPDATE photos_replica SET provider_checksum = NULL WHERE asset_id = ? AND connection_id = ?", w.id, w.b2.id);
    expect(await w.proof()).toMatchObject({ proven: true });
    const { objects, at } = await w.file(w.b2.id, "b2");
    const kept = objects.get(at)!;
    // As long as it was, and one letter another.
    objects.set(at, { ...kept, body: new TextEncoder().encode("photo numbeR 1") });
    expect(await w.proof()).toMatchObject({ proven: false, why: "copies_missing" });
    const big = 33 * 1024 ** 2;
    objects.set(at, { ...kept, body: new Uint8Array(big) });
    await w.sql("UPDATE photos_replica SET size_bytes = ? WHERE asset_id = ? AND connection_id = ?", big, w.id, w.b2.id);
    expect(await w.proof()).toMatchObject({ proven: false, why: "unchecked" });
  });

  it("not when a copy could only be called good without a byte of it read", async () => {
    const w = await world();
    await w.sql("UPDATE photos_replica SET provider_checksum = NULL, sha256 = NULL WHERE asset_id = ? AND connection_id = ?", w.id, w.b2.id);
    // The photo's own checksum decides then: every photo has one, and the copy is read.
    expect(await w.proof()).toMatchObject({ proven: true });
    await w.sql("UPDATE photos_replica SET sha256 = NULL WHERE asset_id = ? AND connection_id = ?", w.id, w.b2.id);
    // It goes from the library between the question and the look at its checksum.
    let once = true;
    w.hook.before = async (host, method) => {
      if (host !== "b2.test" || method !== "HEAD" || !once) return;
      once = false;
      await w.sql("PRAGMA foreign_keys = OFF");
      await w.sql("UPDATE photos_asset SET id = ? WHERE id = ?", `ast_${"9".repeat(26)}`, w.id);
    };
    expect(await w.proof()).toMatchObject({ proven: false, why: "unchecked" });
    expect(once).toBe(false);
  });

  it("reads three copies at a time and no more, and proves all of them", async () => {
    const w = await world();
    const ids = [w.id];
    for (let i = 0; i < 9; i++) ids.push(await w.photo());
    await w.run();
    await w.settle();
    await w.sql("UPDATE photos_replica SET provider_checksum = NULL");
    let [now, most, reads] = [0, 0, 0];
    w.hook.before = async (_host, method) => {
      if (method !== "GET") return;
      reads++;
      most = Math.max(most, ++now);
      await new Promise((go) => setTimeout(go, 5));
      now--;
    };
    expect((await w.ask(ids)).filter((p) => p.proven)).toHaveLength(10);
    expect([reads, most]).toEqual([20, 3]);
  });

  it("not when a provider refuses the sign-in, or is so slow that nobody waits", async () => {
    const w = await world();
    w.hook.before = (host) => (host === "b2.test" ? new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }) : undefined);
    expect(await w.proof()).toMatchObject({ proven: false, why: "unreachable" });
    // Twenty seconds, gone by at once.
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((f: () => void, ms?: number) => real(f, ms === 20_000 ? 50 : ms)) as typeof setTimeout;
    w.hook.before = (host) => (host === "b2.test" ? new Promise<void>(() => undefined) : undefined);
    try {
      expect(await w.proof()).toMatchObject({ proven: false, why: "unreachable" });
    } finally {
      globalThis.setTimeout = real;
    }
  });

  it("starts nothing: what it finds bad is not written down, and no answer is kept", async () => {
    const w = await world();
    const { objects, at } = await w.file(w.b2.id, "b2");
    objects.delete(at);
    const res = await w.photos("/assets:prove", { method: "POST", body: JSON.stringify({ assetIds: [w.id] }) });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [p] = (await data<{ proofs: PhotoProof[] }>(res)).proofs;
    expect(p!.proven).toBe(false);
    expect(Math.abs(Date.now() - Date.parse(p!.at))).toBeLessThan(10_000);
    expect(await w.states()).toEqual(["ok", "ok"]);
    expect(await w.waiting()).toEqual([]);
  });

  it("as shards, when every one of them is there", async () => {
    const w = await placementWorld();
    const cons = [];
    for (const n of ["a", "b", "c"]) cons.push(await w.bucket(n, "primary"));
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "P", connectionIds: cons.map((c) => c.id) }));
    await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] });
    const id = await w.photo();
    const proof = async () => (await w.post<{ proofs: PhotoProof[] }>("/assets:prove", { assetIds: [id] })).proofs[0];
    expect(await proof()).toMatchObject({ proven: false });
    await w.run();
    await w.settleFor(3);
    expect(await proof()).toMatchObject({ proven: true });
    const [shard] = await w.rows<{ path: string; connection_id: string }>("SELECT path, connection_id FROM photos_shard WHERE asset_id = ?", id);
    w.buckets.get(`${cons.find((c) => c.id === shard!.connection_id)!.label}.test`)!.objects.delete(shard!.path);
    expect(await proof()).toMatchObject({ proven: false, why: "copies_missing" });
    expect(await w.rows("SELECT id FROM photos_shard WHERE asset_id = ? AND state <> 'ok'", id)).toEqual([]);
  });
});
