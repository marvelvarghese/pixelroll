import type { ScrubRun } from "@saas/contracts/placement";
import { contextForTenant, controlScope, indexScope, newId, readableAssets, viewerOf, type IndexScope, type TenantContext } from "@saas/photos-db";
import type { StorageAdapter } from "@saas/storage-adapters";
import { audit, sayDamaged } from "./alerts.js";
import { tenant, type Actor, type ConnectionRow } from "./connections.js";
import { checkCopy, READ_MOST } from "./check.js";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, type AssetRow } from "./facts.js";
import { errorResponse, successResponse } from "./http.js";
import { wakeKeeper } from "./keeper.js";
import { connectionAdapter } from "./objects.js";
import { layoutOf } from "./placement.js";
import { COPY_COLUMNS, look, note, type CopyRow } from "./survey.js";

// Scrub (placement design §1; PXP-6): asks each provider whether the copies it
// holds are still there and still what was stored. What is found goes into the
// repair queue, where the photo that needs it most is helped first (keeper.ts).
//
//   full    every copy, by what its provider says of it; weekly. Metadata only,
//           at the lowest priority (PXP-E).
//   sample  0.5% of them, drawn anew each day, with every byte read: a provider
//           that says all is well is not taken at its word for ever.
//
// A provider's checksum that changed proves nothing by itself (a bucket that was
// encrypted again gives each file a new one), so then the file is read; if it is
// the photo, the new checksum is written down and that is all.
//
// A run goes page by page. photos-worker's Workflow drives the weekly and daily
// ones; the keeper drives those a person asked for, and the one after a
// connection that had lost its access is signed in to again. A page that is done
// twice counts once.
//
//   GET|POST  …/storage/scrubs        POST {connectionId?, read?}
//   GET       …/storage/scrubs/{scr}  with the copies it found
//   POST      /v1/internal/tenants/{ten}/scrubs:page   {runId, kind, after, counts}

export const SCRUBS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/scrubs$/;
export const SCRUB_RE = /^\/v1\/organizations\/([^/]+)\/storage\/scrubs\/(scr_[0-9A-HJKMNP-TV-Z]{26})$/;
export const SCRUB_PAGE_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/scrubs:page$/;

export const SAMPLE_RATE = 0.005;
/** Copies looked at in one page: a check takes three requests, and a Worker may make 1,000. */
const FULL_PAGE = 200;
/** When each is read to its end, fewer: an alarm has 15 minutes. */
const READ_PAGE = 20;
/** Rows drawn from for a sample; five of them are read, give or take. */
const SAMPLE_PAGE = 1000;
const AT_ONCE = 6;
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

export type ScrubKind = "full" | "sample";
export interface ScrubCounts {
  checked: number;
  ok: number;
  missing: number;
  mismatch: number;
  errors: number;
}
export const NO_COUNTS: ScrubCounts = { checked: 0, ok: 0, missing: 0, mismatch: 0, errors: 0 };

export interface ScrubJob {
  runId: string;
  kind: ScrubKind;
  /** The last copy that was looked at; "" at the start. */
  after: string;
  /** What the pages before this one came to. */
  counts: ScrubCounts;
  connectionId?: string | null;
  /** Read every byte of every copy, not only of a sample. */
  read?: boolean;
}

/** One page. `after` is null when that was the last: the run is then closed. */
export async function scrubPage(env: Env, ctx: TenantContext, job: ScrubJob, opts: { now?: number; random?: () => number } = {}): Promise<{ after: string | null; counts: ScrubCounts }> {
  const now = opts.now ?? Date.now();
  const random = opts.random ?? Math.random;
  const [s, c] = [indexScope(env, ctx), controlScope(env, ctx)];
  if (job.after === "") await c.atomically([c.insertManyStatement("storage_scrub_run", [{ id: job.runId, kind: job.kind, started_at: now }], { skip: true })]);
  const size = job.kind === "sample" ? SAMPLE_PAGE : job.read ? READ_PAGE : FULL_PAGE;
  const rows = await s.select<CopyRow>("photos_replica", { id: { gt: job.after }, state: { in: ["ok", "suspect", "missing"] }, ...(job.connectionId ? { connection_id: job.connectionId } : {}) }, { columns: COPY_COLUMNS, orderBy: [["id", "asc"]], limit: size });
  // Then the shards: their ids come after every copy's.
  if (rows.length < size) rows.push(...(await shardRows(s, job, size - rows.length)));
  const full = rows.length === size;
  const reads = job.kind === "sample" || job.read === true;
  // Large videos fill a page's time sooner than its rows do. The rest is the next page's.
  let bytes = 0;
  const most = job.read ? rows.findIndex((r) => r.size_bytes <= READ_MOST && (bytes += r.size_bytes) > READ_MOST) : -1;
  if (most > 0) rows.length = most;
  // Made files have no checksum of ours to read them against.
  let drawn = 0;
  const todo = job.kind === "sample" ? rows.filter((r) => r.asset_id && random() < SAMPLE_RATE && (drawn += r.size_bytes) <= READ_MOST) : rows;

  const counts = { ...job.counts };
  const fine: string[] = [];
  const changed: { r: CopyRow; to: "ok" | "missing" | "suspect"; checksum?: string | null }[] = [];
  const open = new Map<string, Promise<StorageAdapter>>();
  const adapterOf = (id: string) => {
    if (!open.has(id)) open.set(id, connectionAdapter(env, ctx, id, `scrub_${job.runId}`, { priority: 9 }).then((a) => a.adapter));
    return open.get(id)!;
  };
  const queue = [...todo];
  const work = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      counts.checked++;
      try {
        const v = await checkCopy(env, ctx, await adapterOf(r.connection_id), r, { read: reads });
        if (v.state === "ok") {
          counts.ok++;
          const moved = v.now.providerChecksum !== null && v.now.providerChecksum !== r.provider_checksum;
          if (r.state === "ok" && !moved) fine.push(r.id);
          else changed.push({ r, to: "ok", ...(moved ? { checksum: v.now.providerChecksum } : {}) });
        } else {
          counts[v.state === "missing" ? "missing" : "mismatch"]++;
          changed.push({ r, to: v.state === "missing" ? "missing" : "suspect" });
        }
      } catch {
        // Not answering is not being gone. It is asked again in the next run.
        counts.errors++;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));

  for (const table of ["photos_replica", "photos_shard"] as const) {
    const ids = fine.filter((id) => tableOf(id) === table);
    if (ids.length) await s.update(table, { id: { in: ids }, state: "ok" }, { verified_at: now });
  }
  if (changed.length) await settle(env, ctx, job, changed, now);
  const last = full || most > 0 ? rows.at(-1)!.id : null;
  await c.update("storage_scrub_run", { id: job.runId }, { ...counts, ...(last === null ? { finished_at: now } : {}) });
  if (last === null) await close(env, ctx, job.runId, counts, now);
  return { after: last, counts };
}

/** Shards as copies are looked at: each is a file with a checksum of its own. */
async function shardRows(s: IndexScope, job: ScrubJob, limit: number): Promise<CopyRow[]> {
  const rows = await s.select<Omit<CopyRow, "derivative_id" | "locked_until">>("photos_shard", { id: { gt: job.after }, state: { in: ["ok", "suspect", "missing"] }, ...(job.connectionId ? { connection_id: job.connectionId } : {}) }, { columns: ["id", "asset_id", "connection_id", "path", "provider_checksum", "sha256", "size_bytes", "state"], orderBy: [["id", "asc"]], limit });
  return rows.map((r) => ({ ...r, derivative_id: null, locked_until: null }));
}
const tableOf = (id: string) => (id.startsWith("shd_") ? "photos_shard" : "photos_replica");

/** Writes down what changed, and puts the photos it changed for in the queue. */
async function settle(env: Env, ctx: TenantContext, job: ScrubJob, changed: { r: CopyRow; to: "ok" | "missing" | "suspect"; checksum?: string | null }[], now: number): Promise<void> {
  const [s, c] = [indexScope(env, ctx), controlScope(env, ctx)];
  // Known to be bad before this run, and still: found once, by the run that found it.
  const found = changed.filter((x) => x.to !== "ok" && x.r.state === "ok");
  const derived = found.filter((x) => x.r.derivative_id).map((x) => x.r.derivative_id!);
  const owners = new Map(derived.length ? (await s.select<{ id: string; asset_id: string }>("photos_derivative", { id: { in: derived } }, { columns: ["id", "asset_id"] })).map((d) => [d.id, d.asset_id]) : []);
  if (found.length) {
    await c.atomically([c.insertManyStatement("storage_scrub_finding", found.map(({ r, to }) => ({ run_id: job.runId, replica_id: r.id, connection_id: r.connection_id, asset_id: r.asset_id ?? owners.get(r.derivative_id!) ?? null, state: to === "missing" ? "missing" : "damaged", found_at: now })), { skip: true })]);
  }
  // After what was found is written down: done again, it would not look new.
  // Only if the row is as it was: a copy that was moved or repaired meanwhile is another copy.
  await s.atomically(changed.map(({ r, to, checksum }) => s.updateStatement(tableOf(r.id), { id: r.id, path: r.path, state: r.state }, { state: to, ...(to === "ok" ? { verified_at: now } : {}), ...(checksum === undefined ? {} : { provider_checksum: checksum }) })));
  const others = changed.filter((x) => x.r.derivative_id && !owners.has(x.r.derivative_id)).map((x) => x.r.derivative_id!);
  const more = others.length ? await s.select<{ asset_id: string }>("photos_derivative", { id: { in: others } }, { columns: ["asset_id"] }) : [];
  const ids = [...new Set([...changed.flatMap((x) => (x.r.asset_id ? [x.r.asset_id] : [])), ...owners.values(), ...more.map((m) => m.asset_id)])];
  const assets = await s.select<AssetRow>("photos_asset", { id: { in: ids } }, { columns: ASSET_COLUMNS });
  await note(s, await look(env, ctx, await layoutOf(env, ctx), assets, now), now, { fresh: true });
  await wakeKeeper(env, ctx.tenantId);
}

/** The end of a run: who should hear of it does, once for each connection. */
async function close(env: Env, ctx: TenantContext, runId: string, counts: ScrubCounts, now: number): Promise<void> {
  const c = controlScope(env, ctx);
  // A page that was done again can have met copies already repaired; what was found the first time still was.
  const [gone, bad] = [await c.count("storage_scrub_finding", { run_id: runId, state: "missing" }), await c.count("storage_scrub_finding", { run_id: runId, state: "damaged" })];
  if (gone > counts.missing || bad > counts.mismatch) {
    const [missing, mismatch] = [Math.max(gone, counts.missing), Math.max(bad, counts.mismatch)];
    await c.update("storage_scrub_run", { id: runId }, { missing, mismatch, ok: Math.max(0, counts.checked - missing - mismatch - counts.errors) });
  }
  const found = await c.select<{ connection_id: string; asset_id: string | null; state: string }>("storage_scrub_finding", { run_id: runId }, { columns: ["connection_id", "asset_id", "state"], limit: 1000 });
  for (const id of new Set(found.map((f) => f.connection_id))) {
    const row = await c.first<ConnectionRow>("storage_connection", { id });
    if (!row) continue;
    const theirs = found.filter((f) => f.connection_id === id);
    const missing = await c.count("storage_scrub_finding", { run_id: runId, connection_id: id, state: "missing" });
    const damaged = await c.count("storage_scrub_finding", { run_id: runId, connection_id: id, state: "damaged" });
    await audit(env, ctx, "photos.replica.lost", row, `${missing + damaged} ${missing + damaged === 1 ? "copy" : "copies"} on "${row.label}" missing or damaged`, { payload: { runId, missing, damaged, assetIds: [...new Set(theirs.flatMap((f) => f.asset_id ?? []))].slice(0, 100) } });
    const who = await c.first<{ created_by: string | null; alert_email: string | null }>("storage_connection_health", { connection_id: id });
    // Of what it was the last to hold.
    const lost = await indexScope(env, ctx).count("photos_asset", { id: { in: theirs.flatMap((f) => f.asset_id ?? []) }, replica_state: "lost" });
    if (who?.alert_email) await sayDamaged(env, ctx, row, { email: who.alert_email, userId: who.created_by }, { runId, copies: missing + damaged, lost });
  }
  const old = await c.select<{ id: string }>("storage_scrub_run", { started_at: { lt: now - KEEP_MS } }, { columns: ["id"], limit: 200 });
  const ids = { in: old.map((o) => o.id) };
  if (old.length) await c.atomically([c.deleteStatement("storage_scrub_finding", { run_id: ids }), c.deleteStatement("storage_scrub_scope", { run_id: ids }), c.deleteStatement("storage_scrub_run", { id: ids })]);
}

/** A copy that a scrub had found bad has been made good, there or elsewhere. Safe to say twice. */
export async function healed(env: Env, ctx: TenantContext, replicaId: string, now = Date.now()): Promise<void> {
  const c = controlScope(env, ctx);
  const runs = await c.select<{ run_id: string }>("storage_scrub_finding", { replica_id: replicaId }, { columns: ["run_id"] });
  if (runs.length === 0) return;
  await c.update("storage_scrub_finding", { replica_id: replicaId, repaired_at: null }, { repaired_at: now });
  for (const { run_id } of runs) await c.update("storage_scrub_run", { id: run_id }, { repaired: await c.count("storage_scrub_finding", { run_id, repaired_at: { not: null } }) });
}

export async function handleScrubPage(request: Request, env: Env, tenantId: string, requestId: string): Promise<Response> {
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const b = (await request.json().catch(() => null)) as Partial<ScrubJob> | null;
  if (!b || typeof b.runId !== "string" || !b.runId.startsWith("scr_") || (b.kind !== "full" && b.kind !== "sample") || typeof b.after !== "string") return errorResponse("validation_failed", "runId, kind and after", 400, requestId);
  return successResponse(await scrubPage(env, ctx, { runId: b.runId, kind: b.kind, after: b.after, counts: { ...NO_COUNTS, ...b.counts } }), requestId);
}

interface RunRow extends ScrubCounts {
  id: string;
  kind: ScrubKind;
  started_at: number;
  finished_at: number | null;
  repaired: number;
}

const iso = (at: number) => new Date(at).toISOString();
const wire = (r: RunRow, scope: { connection_id: string | null; reason: string } | undefined): ScrubRun => ({
  id: r.id, kind: r.kind, reason: (scope?.reason ?? "scheduled") as ScrubRun["reason"], connectionId: scope?.connection_id ?? null, startedAt: iso(r.started_at), finishedAt: r.finished_at === null ? null : iso(r.finished_at),
  checked: r.checked, ok: r.ok, missing: r.missing, mismatch: r.mismatch, errors: r.errors, repaired: r.repaired,
});

export async function handleScrubs(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  if (request.method === "GET") {
    const runs = await c.select<RunRow>("storage_scrub_run", {}, { orderBy: [["started_at", "desc"]], limit: 50 });
    const scopes = new Map((await c.select<{ run_id: string; connection_id: string | null; reason: string }>("storage_scrub_scope", { run_id: { in: runs.map((r) => r.id) } })).map((x) => [x.run_id, x]));
    return successResponse(runs.map((r) => wire(r, scopes.get(r.id))), requestId);
  }
  const b = ((await request.json().catch(() => null)) ?? {}) as { connectionId?: unknown; read?: unknown };
  if (b.read !== undefined && typeof b.read !== "boolean") return errorResponse("validation_failed", "read: true to read every byte, or false", 400, requestId);
  const connection = b.connectionId === undefined ? null : typeof b.connectionId === "string" ? await c.first<ConnectionRow>("storage_connection", { id: b.connectionId, state: { not: "removed" } }) : null;
  if (b.connectionId !== undefined && !connection) return errorResponse("not_found", "No such connection", 404, requestId);
  const id = await beginScrub(env, ctx, { connectionId: connection?.id ?? null, reason: "asked", read: b.read === true, askedBy: actor.id });
  if (!id) return errorResponse("conflict", "One is running already", 409, requestId);
  return successResponse(wire((await c.first<RunRow>("storage_scrub_run", { id }))!, { connection_id: connection?.id ?? null, reason: "asked" }), requestId, 202);
}

/** A run with the copies it found, of photos this person may see: someone's locked photo is theirs alone, even as an id in a list. */
export async function handleScrub(env: Env, org: string, id: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  const run = await c.first<RunRow>("storage_scrub_run", { id });
  if (!run) return errorResponse("not_found", "No such run", 404, requestId);
  const scope = await c.first<{ connection_id: string | null; reason: string }>("storage_scrub_scope", { run_id: id });
  const found = await c.select<{ replica_id: string; connection_id: string; asset_id: string | null; state: "missing" | "damaged"; repaired_at: number | null }>("storage_scrub_finding", { run_id: id }, { orderBy: [["replica_id", "asc"]], limit: 1000 });
  const seen = new Set((await readableAssets<{ id: string }>(env, ctx, await viewerOf(env, ctx), found.flatMap((f) => f.asset_id ?? []))).map((a) => a.id));
  const findings = found.filter((f) => f.asset_id && seen.has(f.asset_id)).map((f) => ({ assetId: f.asset_id!, connectionId: f.connection_id, state: f.state, repairedAt: f.repaired_at === null ? null : iso(f.repaired_at) }));
  return successResponse({ ...wire(run, scope ?? undefined), findings }, requestId);
}

/** Starts a run that the keeper sees through. Null when one like it is still going. */
export async function beginScrub(env: Env, ctx: TenantContext, v: { connectionId: string | null; reason: "asked" | "reconnected"; read: boolean; askedBy?: string }): Promise<string | null> {
  const c = controlScope(env, ctx);
  const now = Date.now();
  const going = await c.select<{ id: string }>("storage_scrub_run", { finished_at: null, started_at: { gt: now - 24 * 60 * 60 * 1000 } }, { columns: ["id"] });
  if (going.length && (await c.count("storage_scrub_scope", { run_id: { in: going.map((g) => g.id) }, connection_id: v.connectionId })) > 0) return null;
  const id = newId("scr", now);
  await c.atomically([
    c.insertStatement("storage_scrub_run", { id, kind: "full", started_at: now }),
    c.insertStatement("storage_scrub_scope", { run_id: id, connection_id: v.connectionId, reason: v.reason, asked_by: v.askedBy ?? null }),
  ]);
  await wakeKeeper(env, ctx.tenantId, { scrub: { runId: id, kind: "full", after: "", counts: NO_COUNTS, connectionId: v.connectionId, read: v.read } });
  return id;
}
