import { createHash } from "node:crypto";
import type { StorageConnection, StorageHealth } from "@saas/contracts/photos";
import type { ScrubRun, ScrubRunDetail } from "@saas/contracts/placement";
import { contextForTenant } from "@saas/photos-db";
import type { Env } from "@photos-worker/env";
import { begin, scrubPages } from "@photos-worker/scrub";
import { CRON_FULL, CRON_SAMPLE, scheduledScrub, ScrubWorkflow } from "@photos-worker/scrub-workflow";
import { NO_COUNTS, scrubPage } from "@storage-hub-worker/scrub";
import { data, errorCode, pass, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

/** A photo with a copy on each of two buckets, and the means to break them. */
async function two() {
  const w = await placementWorld();
  const [r2, b2] = [await w.bucket("r2", "primary"), await w.bucket("b2", "backup")];
  const id = await w.photo();
  const at = async (con: StorageConnection, assetId = id) => (await w.copies(assetId)).find((c) => c.connection_id === con.id)!;
  const object = async (name: string, con: StorageConnection, assetId = id) => w.buckets.get(`${name}.test`)!.objects.get((await at(con, assetId)).path)!;
  /** The weekly run, as its Workflow does it. */
  const full = async (kind: "full" | "sample" = "full") => {
    const end = await scrubPages(w.env as never, w.tenantId, kind, begin(), 50);
    expect(end.after).toBeNull();
    await w.settle();
    return data<ScrubRunDetail>(await w.call(`/storage/scrubs/${end.runId}`));
  };
  const remove = async (name: string, con: StorageConnection, assetId = id) => void w.buckets.get(`${name}.test`)!.objects.delete((await at(con, assetId)).path);
  /** Other bytes at the same place, as the provider tells it; `quietly`, it says nothing has changed. */
  const damage = async (name: string, con: StorageConnection, quietly = false) => {
    const o = await object(name, con);
    o.body = o.body.slice().reverse();
    if (!quietly) o.etag = createHash("md5").update(o.body).digest("hex");
  };
  return { ...w, r2, b2, id, at, object, full, remove, damage };
}

describe("scrub", () => {
  it("verifies two healthy copies and records the run", async () => {
    const w = await two();
    expect(await w.full()).toMatchObject({ kind: "full", reason: "scheduled", checked: 2, ok: 2, missing: 0, mismatch: 0, errors: 0, repaired: 0, finishedAt: expect.any(String), findings: [] });
    expect(await w.state(w.id)).toBe("ok");
    expect(await data<ScrubRun[]>(await w.call("/storage/scrubs"))).toHaveLength(1);
    expect((await data<StorageHealth>(await w.call("/storage/health"))).lastScrub).toMatchObject({ kind: "full", checked: 2, repaired: 0 });
  });

  it("finds a copy deleted by hand, and repairs it from the healthy one", async () => {
    const w = await two();
    await w.remove("b2", w.b2);
    const run = await w.full();
    expect(run).toMatchObject({ missing: 1, repaired: 1, findings: [{ assetId: w.id, connectionId: w.b2.id, state: "missing", repairedAt: expect.any(String) }] });
    expect(new TextDecoder().decode((await w.object("b2", w.b2)).body)).toBe("photo number 1");
    expect(await w.state(w.id)).toBe("ok");
    expect((await w.copies(w.id)).map((c) => c.state)).toEqual(["ok", "ok"]);
    expect((await w.rows<{ n: number }>("SELECT count(*) AS n FROM photos_change WHERE entity = 'replica'"))[0]!.n).toBeGreaterThan(0);
    const types = (await w.events()).filter((e) => e.type.startsWith("photos.replica")).map((e) => [e.type, (JSON.parse(e.payload) as { assetIds: string[] }).assetIds]);
    expect(types).toEqual([["photos.replica.lost", [w.id]], ["photos.replica.repaired", [w.id]]]);
    expect(w.mail.filter((m) => m.templateKey === "storage.copies.damaged")).toMatchObject([{ recipient: { address: "usr_owner@example.com" }, templateData: { label: "b2", copies: 1, lost: 0 } }]);
  });

  it("finds a corrupted copy by its checksum, repairs it, and the damaged file goes", async () => {
    const w = await two();
    const old = (await w.at(w.r2)).path;
    await w.damage("r2", w.r2);
    expect(await w.full()).toMatchObject({ mismatch: 1, repaired: 1 });
    expect((await w.vouched()).get(w.id)).toBe(2);
    expect((await w.at(w.r2)).path).not.toBe(old);
    // Nothing was written over; the old file goes to the trash, and from there in a week.
    await w.settle();
    const trash = () => w.on("r2").filter((k) => k.includes("/.photos/trash/"));
    expect([w.on("r2").includes(old), trash().length]).toEqual([false, 1]);
    pass(8 * 86_400_000);
    await w.settle();
    expect(trash()).toEqual([]);
  });

  it("finds a copy its provider says nothing is wrong with, when it reads it", async () => {
    const w = await two();
    await w.damage("r2", w.r2, true);
    expect(await w.full()).toMatchObject({ mismatch: 0, ok: 2 });
    const run = await data<ScrubRun>(await w.call("/storage/scrubs", "POST", { read: true }));
    await w.settle();
    expect(await data<ScrubRun>(await w.call(`/storage/scrubs/${run.id}`))).toMatchObject({ reason: "asked", mismatch: 1, repaired: 1 });
    expect((await w.vouched()).get(w.id)).toBe(2);
  });

  it("does not take a new checksum for a new file: a bucket encrypted again still holds the photo", async () => {
    const w = await two();
    for (const [name, con] of [["r2", w.r2], ["b2", w.b2]] as const) (await w.object(name, con)).etag = `reencrypted-${name}`;
    expect(await w.full()).toMatchObject({ ok: 2, mismatch: 0 });
    // Written down, so that the next run need not read it again.
    w.buckets.get("r2.test")!.requests.length = 0;
    expect(await w.full()).toMatchObject({ ok: 2 });
    expect(w.buckets.get("r2.test")!.requests.filter((r) => r.method === "GET")).toEqual([]);
    expect(await w.state(w.id)).toBe("ok");
  });

  it("marks the asset last_copy, then lost, when nothing healthy remains, and says so plainly", async () => {
    const w = await two();
    w.hook.before = (host, method) => {
      // Nothing can be written, so nothing can be repaired.
      if (method === "PUT" || method === "POST") throw new TypeError("fetch failed");
    };
    await w.remove("b2", w.b2);
    await w.full();
    expect(await w.state(w.id)).toBe("last_copy");
    await w.remove("r2", w.r2);
    await w.full();
    expect(await w.state(w.id)).toBe("lost");
    expect((await w.copies(w.id)).map((c) => c.state)).toEqual(["missing", "missing"]);
    expect(await w.waiting()).toMatchObject([{ asset_id: w.id, reason: "lost", held: 0 }]);
    expect(w.mail.at(-1)).toMatchObject({ templateKey: "storage.copies.damaged", templateData: { label: "r2", copies: 1, lost: 1 } });
  });

  it("takes a lost photo back when its file is there again", async () => {
    const w = await two();
    const kept = { ...(await w.object("r2", w.r2)) };
    const { path } = await w.at(w.r2);
    await w.remove("b2", w.b2);
    await w.remove("r2", w.r2);
    await w.full();
    expect(await w.state(w.id)).toBe("lost");
    w.buckets.get("r2.test")!.objects.set(path, kept);
    await w.full();
    expect(await w.state(w.id)).toBe("ok");
    expect((await w.vouched()).get(w.id)).toBe(2);
  });

  it("takes no answer for no news: nothing is marked, nothing repaired", async () => {
    const w = await two();
    w.buckets.get("b2.test")!.down = true;
    expect(await w.full()).toMatchObject({ checked: 2, ok: 1, errors: 1, missing: 0 });
    expect((await w.copies(w.id)).map((c) => c.state)).toEqual(["ok", "ok"]);
    expect(await w.waiting()).toEqual([]);
  });

  it("samples about 0.5% in a daily pass, reading the bytes", async () => {
    const w = await two();
    const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
    await w.damage("r2", w.r2, true);
    const sample = (n: number, roll: number) => scrubPage(w.env as never, ctx, { runId: `scr_${n}`, kind: "sample", after: "", counts: NO_COUNTS }, { random: () => roll });
    expect((await sample(1, 0.9)).counts.checked).toBe(0);
    expect((await sample(2, 0.0051)).counts.checked).toBe(0);
    expect((await sample(3, 0.0049)).counts).toMatchObject({ checked: 2, ok: 1, mismatch: 1 });
  });

  it("repairs thumbnails too, after the photo", async () => {
    const w = await two();
    await w.run();
    await w.settle();
    for (const k of w.on("b2")) w.buckets.get("b2.test")!.objects.delete(k);
    const wrote: string[] = [];
    w.hook.before = (host, method, key) => void (host === "b2.test" && method === "PUT" && wrote.push(key.includes(".photos/") ? "thumbnail" : "photo"));
    const run = await w.full();
    expect(run.repaired).toBe(run.missing);
    expect(run.missing).toBeGreaterThan(1);
    expect(wrote[0]).toBe("photo");
    expect(wrote).toContain("thumbnail");
    expect(w.on("b2")).toHaveLength(w.on("r2").length);
  });

  it("a thumbnail that no connection has any more is made again from the photo", async () => {
    const w = await two();
    await w.run();
    await w.settle();
    for (const b of ["r2", "b2"]) for (const k of w.on(b)) if (k.includes(".photos/")) w.buckets.get(`${b}.test`)!.objects.delete(k);
    await w.full();
    expect(await w.rows("SELECT state, reason FROM photos_job")).toEqual([{ state: "failed", reason: "thumbnail_lost" }]);
    await w.post("/jobs:retry", {});
    await w.run();
    expect((await w.photos(`/assets/${w.id}/thumbnail`)).status).toBe(200);
    await w.settleFor(7);
    expect(await w.waiting()).toEqual([]);
  });

  it("goes over any number of copies, and a page that is done twice counts once", async () => {
    const w = await placementWorld();
    const r2 = await w.bucket("r2", "primary");
    const idx = w.env.DB_IDX_00 as D1Database;
    const N = 410;
    for (let i = 0; i < N; i++) {
      const n = String(i).padStart(26, "0");
      const gone = i % 100 === 7;
      const body = new TextEncoder().encode(`p${i}`);
      const md5 = createHash("md5").update(body).digest("hex");
      if (!gone) w.buckets.get("r2.test")!.objects.set(`pix/${i}`, { body, etag: md5, meta: {}, at: 0 });
      await idx.prepare("INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, replica_state, created_at, updated_at) VALUES (?, ?, ?, 'usr_owner', ?, 'image', 'image/jpeg', ?, 1, 'ok', 1, 1)").bind(`ast_${n}`, w.tenantId, w.libraryId, n.padStart(40, "0"), body.length).run();
      await idx.prepare("INSERT INTO photos_replica (id, tenant_id, asset_id, connection_id, path, provider_checksum, checksum_kind, sha256, size_bytes, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'etag', ?, ?, 'ok', 1)").bind(`rep_${n}`, w.tenantId, `ast_${n}`, r2.id, `pix/${i}`, md5, createHash("sha256").update(body).digest("hex"), body.length).run();
    }
    const start = begin();
    const one = await scrubPages(w.env as never, w.tenantId, "full", start, 1);
    expect(one.after).not.toBeNull();
    await scrubPages(w.env as never, w.tenantId, "full", start, 1); // its answer was lost
    const end = await scrubPages(w.env as never, w.tenantId, "full", one, 50);
    expect(end).toMatchObject({ after: null, counts: { checked: N, ok: N - 5, missing: 5 } });
    const run = await data<ScrubRunDetail>(await w.call(`/storage/scrubs/${end.runId}`));
    expect(run).toMatchObject({ checked: N, missing: 5 });
    expect(run.findings).toHaveLength(5);
    // The health page's counter against the index itself: one copy each was wanted, so none is left.
    const health = await data<StorageHealth>(await w.call("/storage/health"));
    const [direct] = await w.rows<{ n: number }>("SELECT count(*) AS n FROM photos_asset a WHERE a.trashed_at IS NULL AND (SELECT count(*) FROM photos_replica r WHERE r.asset_id = a.id AND r.state = 'ok') = 0");
    expect(health.replicas!.lost).toBe(5);
    expect(direct!.n).toBe(5);
  }, 30_000);

  it("the cron starts one instance per tenant, full on Sundays and a sample daily, which sees the run through", async () => {
    const w = await two();
    const created: { params: { tenantId: string; kind: "full" | "sample" } }[] = [];
    const e = { ...w.env, SCRUB: { create: async (o: never) => void created.push(o) } } as unknown as Env;
    expect(await scheduledScrub(e, CRON_FULL)).toBe(1);
    expect(await scheduledScrub(e, CRON_SAMPLE)).toBe(1);
    expect(created).toEqual([expect.objectContaining({ params: { tenantId: w.tenantId, kind: "full" } }), expect.objectContaining({ params: { tenantId: w.tenantId, kind: "sample" } })]);
    const steps: string[] = [];
    const step = { do: async (n: string, a: unknown, b?: unknown) => (steps.push(n), structuredClone(await ((typeof a === "function" ? a : b) as () => Promise<unknown>)())) };
    expect(await new ScrubWorkflow({} as never, w.env as never).run({ payload: created[0]!.params } as never, step as never)).toMatchObject({ after: null, counts: { checked: 2, ok: 2 } });
    expect(steps).toEqual(["begin", "pages 1"]);
  });
});

describe("the health page's counters", () => {
  it("say what the index says, photo by photo", async () => {
    const w = await placementWorld();
    const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup"), await w.bucket("c", "backup")];
    const ids: string[] = [];
    for (let i = 0; i < 9; i++) ids.push(await w.photo());
    const drop = async (i: number, n: number) => {
      for (const c of (await w.copies(ids[i]!)).slice(0, n)) w.buckets.get(`${["a", "b", "c"][cons.findIndex((x) => x.id === c.connection_id)]}.test`)!.objects.delete(c.path);
    };
    await drop(0, 1);
    await drop(1, 2);
    await drop(2, 2);
    await drop(3, 3);
    w.hook.before = (_h, method) => {
      if (method === "PUT") throw new TypeError("fetch failed");
    };
    await scrubPages(w.env as never, w.tenantId, "full", begin(), 50);
    await w.settle();
    const { replicas } = await data<StorageHealth>(await w.call("/storage/health"));
    const copies = "(SELECT count(*) FROM photos_replica r WHERE r.asset_id = a.id AND r.state = 'ok')";
    const [direct] = await w.rows<Record<string, number>>(`SELECT sum(${copies} = 1) AS last, sum(${copies} = 0) AS lost, sum(${copies} = 2) AS under FROM photos_asset a`);
    expect(replicas).toEqual({ lastCopy: direct!.last, lost: direct!.lost, underReplicated: direct!.under });
    expect(replicas).toEqual({ lastCopy: 2, lost: 1, underReplicated: 1 });
  });
});

describe("a source that lies", () => {
  it("is not copied from: its copy is marked, another is used, and it is made good too", async () => {
    const w = await placementWorld();
    const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
    const id = await w.photo();
    // Damaged, and its provider says nothing has changed.
    const a = (await w.copies(id)).find((c) => c.connection_id === cons[0]!.id)!;
    const o = w.buckets.get("a.test")!.objects.get(a.path)!;
    o.body = o.body.slice().reverse();
    // The quickest to answer, so the first to be asked.
    await w.control.prepare("UPDATE storage_connection_health SET latency_ms = CASE connection_id WHEN ? THEN 1 ELSE 900 END").bind(cons[0]!.id).run();
    await w.bucket("c", "backup");
    await w.settleFor(2);
    expect((await w.vouched()).get(id)).toBe(3);
    expect((await w.control.prepare("SELECT error FROM storage_transfer WHERE state = 'failed'").all<{ error: string }>()).results).toEqual([{ error: expect.stringMatching(/^source_damaged/) }]);
    // Nothing of the failed copy is left behind.
    expect(w.originals("c")).toHaveLength(1);
  });
});

describe("the order of repairs", () => {
  it("a photo down to its last copy goes before a backlog, a favourite before the rest, and the oldest first", async () => {
    const w = await placementWorld();
    await w.bucket("a", "primary");
    const b = await w.bucket("b", "backup");
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await w.photo(i === 4 ? { "x-pixelroll-favourite": "true" } : {}));
    // Three lost a copy; then a new backup asks for a copy of all six.
    for (const i of [2, 4, 5]) w.buckets.get("b.test")!.objects.delete((await w.copies(ids[i]!)).find((c) => c.connection_id === b.id)!.path);
    await scrubPages(w.env as never, w.tenantId, "full", begin(), 50);
    await w.bucket("c", "backup");
    await w.keepers.ring();
    await w.keepers.ring();
    // As the transfer queue takes them; three run side by side, so their writes can overtake each other.
    const queue = (await w.control.prepare("SELECT asset_id, priority FROM storage_transfer ORDER BY priority, created_at, id").all<{ asset_id: string; priority: number }>()).results;
    const first = [...new Set(queue.map((q) => q.asset_id))];
    expect(first.slice(0, 3)).toEqual([ids[4], ids[2], ids[5]]);
    expect(first.slice(3)).toEqual([ids[0], ids[1], ids[3]]);
    await w.settle();
    expect(await w.waiting()).toEqual([]);
    expect([...(await w.vouched()).values()]).toEqual([3, 3, 3, 3, 3, 3]);
  });
});

describe("a scrub somebody asks for", () => {
  it("is for owners and admins, of all or one connection, one at a time, and its findings only for people of the library", async () => {
    const w = await two();
    await w.remove("b2", w.b2);
    expect(await errorCode(await w.call("/storage/scrubs", "POST", {}, "usr_viewer"))).toEqual([403, "forbidden"]);
    expect((await w.call("/storage/scrubs", "POST", { connectionId: "con_00000000000000000000000000" })).status).toBe(404);
    expect((await w.call("/storage/scrubs", "POST", { read: "yes" })).status).toBe(400);
    const run = await data<ScrubRun>(await w.call("/storage/scrubs", "POST", { connectionId: w.b2.id }, "usr_admin"));
    expect(run).toMatchObject({ reason: "asked", connectionId: w.b2.id, finishedAt: null });
    expect(await errorCode(await w.call("/storage/scrubs", "POST", { connectionId: w.b2.id }))).toEqual([409, "conflict"]);
    await w.settle();
    const detail = async (actor: string) => data<ScrubRunDetail>(await w.call(`/storage/scrubs/${run.id}`, "GET", undefined, actor));
    expect(await detail("usr_owner")).toMatchObject({ checked: 1, missing: 1, repaired: 1, findings: [{ assetId: w.id }] });
    expect(await detail("usr_admin")).toMatchObject({ missing: 1, findings: [] });
    expect((await w.call("/storage/scrubs", "POST", { connectionId: w.b2.id })).status).toBe(202);
  });

  it("starts by itself when a connection that lost its access is signed in to again", async () => {
    const w = await two();
    w.hook.before = (host) => (host === "b2.test" ? new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 }) : undefined);
    await w.call(`/storage/connections/${w.b2.id}:probe`, "POST");
    expect(await w.connection(w.b2.id)).toMatchObject({ breaker: "open", breakerReason: "auth" });
    w.hook.before = undefined;
    await w.remove("b2", w.b2);
    pass(1000);
    await w.call(`/storage/connections/${w.b2.id}:probe`, "POST");
    await w.settle();
    expect((await data<ScrubRun[]>(await w.call("/storage/scrubs")))[0]).toMatchObject({ reason: "reconnected", connectionId: w.b2.id, missing: 1, repaired: 1 });
    expect((await w.vouched()).get(w.id)).toBe(2);
  });
});

describe("scrubbing large files", () => {
  const GIB = 1024 ** 3;
  const setup = async (size: number) => {
    const w = await placementWorld();
    await w.bucket("r2", "primary");
    const ids = [await w.photo(), await w.photo(), await w.photo()];
    await w.rows("UPDATE photos_replica SET size_bytes = ? WHERE asset_id IS NOT NULL RETURNING id", size);
    const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
    await (w.env.DB_CONTROL as D1Database).prepare("DELETE FROM storage_scrub_run").run();
    const page = (after = "", kind: "full" | "sample" = "full") => scrubPage(w.env as never, ctx, { runId: "scr_00000000000000000000000001", kind, after, counts: NO_COUNTS, read: kind === "full" }, { random: () => 0 });
    return { ...w, ids, page };
  };

  it("reads no more in one page than there is time for, and goes on from there", async () => {
    const w = await setup(3 * GIB);
    let after: string | null = "";
    const pages: number[] = [];
    while (after !== null && pages.length < 9) {
      const p = await w.page(after);
      pages.push(p.counts.checked);
      after = p.after;
    }
    expect([after, pages]).toEqual([null, [1, 1, 1]]);
    expect((await w.page("", "sample")).counts.checked).toBe(1);
  });

  it("takes the provider's word for one that is too large to read, and does not call it damaged when that changed", async () => {
    const w = await setup(5 * GIB);
    let etag = "";
    const asked: string[] = [];
    w.hook.before = (_h, method, key) => {
      if (key.includes(".pixelroll/")) return;
      asked.push(method);
      const own = w.buckets.get("r2.test")!.objects.get(key.replace(/^photos\//, ""));
      return new Response(null, { headers: { "content-length": String(5 * GIB), etag: `"${etag || own?.etag}"` } });
    };
    expect(await w.page()).toMatchObject({ counts: { checked: 3, ok: 3 } });
    etag = "0".repeat(32);
    expect(await w.page()).toMatchObject({ counts: { checked: 3, ok: 0, mismatch: 0, errors: 3 } });
    expect(new Set(asked)).toEqual(new Set(["HEAD"]));
    for (const id of w.ids) expect((await w.copies(id)).map((c) => c.state)).toEqual(["ok"]);
  });
});
