import { AssetQuery, contextForTenant, indexScope, listTenantIds, outdatedAssets, type IndexScope } from "@saas/photos-db";
import type { PhotosJobs } from "@saas/contracts/photos";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { open } from "./open.js";
import { PIPELINE } from "./pipeline.js";

// The jobs routes (photos-api design §2): what the pipeline has left to do,
// what it gave up on and why, and running those again.
//
//   GET  …/photos/jobs?library=lib_…
//   POST …/photos/jobs:retry   {libraryId?, assetIds?}

export const JOBS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/jobs$/;
export const JOBS_RETRY_RE = /^\/v1\/organizations\/([^/]+)\/photos\/jobs:retry$/;
export const USAGE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/server-usage$/;
const LIBRARY_RE = /^lib_[0-9A-HJKMNP-TV-Z]{26}$/;
const ASSET_RE = /^ast_[0-9A-HJKMNP-TV-Z]{26}$/;

/** A Workflow that has not said anything for this long is not running. */
const STUCK_MS = 60 * 60_000;
const PER_CALL = 100;
/** The daily sweep stops trying a file that failed this often; a person still can. */
const SWEEP_ATTEMPTS = 5;

interface JobRow {
  asset_id: string;
  library_id: string;
  state: "pending" | "running" | "failed";
  attempts: number;
  reason: string | null;
  updated_at: number;
}

export async function startPipeline(env: Env, tenantId: string, assetId: string, again?: number): Promise<boolean> {
  if (!env.ASSET_PIPELINE) return false;
  // An instance's name can be used once, so running a file again needs a new one.
  const id = again === undefined ? assetId : `${assetId}-${again.toString(36)}`;
  return env.ASSET_PIPELINE.create({ id, params: { tenantId, assetId } }).then(
    () => true,
    () => false,
  );
}

export async function handleJobs(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const library = new URL(request.url).searchParams.get("library");
  if (library !== null && !LIBRARY_RE.test(library)) return errorResponse("validation_failed", "library: a library id", 400, requestId);
  const { s } = o;
  const where = { kind: PIPELINE, library_id: { in: [...o.viewer.libraries.keys()].filter((l) => library === null || l === library) } };
  const [waiting, claimed, gaveUp] = await Promise.all((["pending", "running", "failed"] as const).map((state) => s.count("photos_media_job", { library_id: where.library_id, state })));
  const [pending, running, failed, rows] = await Promise.all([
    s.count("photos_job", { ...where, state: "pending" }),
    s.count("photos_job", { ...where, state: "running" }),
    s.count("photos_job", { ...where, state: "failed" }),
    s.select<JobRow>("photos_job", { ...where, state: "failed" }, { orderBy: [["updated_at", "desc"]], limit: PER_CALL }),
  ]);
  const names = rows.length ? await s.select<{ id: string; original_name: string | null }>("photos_asset", { id: { in: rows.map((r) => r.asset_id) } }, { columns: ["id", "original_name"] }) : [];
  const nameOf = new Map(names.map((n) => [n.id, n.original_name]));
  const data: PhotosJobs = {
    pipeline: { pending, running, failed },
    largeVideos: { waiting: waiting!, running: claimed!, failed: gaveUp! },
    failures: rows.map((r) => ({ assetId: r.asset_id, libraryId: r.library_id, originalName: nameOf.get(r.asset_id) ?? null, reason: r.reason ?? "internal_error", attempts: r.attempts, at: new Date(r.updated_at).toISOString() })),
  };
  return successResponse(data, requestId);
}

/**
 * GET …/photos/server-usage: how much each person has in the libraries of a
 * virtual server, and its pipeline. Counts only, and not limited to what the
 * asker sees: the Immich gateway asks, for an admin of that server. It says
 * which libraries (`scoped` in router.ts), which api-edge never passes on.
 */
export async function handleServerUsage(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  if (!env.LIBRARY_SCOPE) return errorResponse("not_found", "Route not found", 404, requestId);
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const libraryIds = [...env.LIBRARY_SCOPE];
  const where = { kind: PIPELINE, library_id: { in: libraryIds } };
  const [people, pending, running, failed] = await Promise.all([new AssetQuery(env, o.ctx).usage(libraryIds), ...(["pending", "running", "failed"] as const).map((state) => o.s.count("photos_job", { ...where, state }))]);
  return successResponse({ people: people.map((r) => ({ userId: r.owner, photos: r.photos, videos: r.videos, photoBytes: r.photo_bytes, videoBytes: r.video_bytes })), pipeline: { pending, running, failed } }, requestId);
}

/** Starts the pipeline again for jobs that failed or are stuck; returns how many started. */
async function rerun(env: Env, s: IndexScope, jobs: JobRow[], now: number): Promise<number> {
  let started = 0;
  for (const j of jobs) {
    // Marked first: a Workflow that starts at once must not find it failed, and a second caller must not start it too.
    await s.atomically([
      s.updateStatement("photos_job", { asset_id: j.asset_id, kind: PIPELINE }, { state: "pending", updated_at: now }),
      s.updateStatement("photos_asset", { id: j.asset_id, pipeline_state: { not: "done" } }, { pipeline_state: "pending" }),
    ]);
    if (await startPipeline(env, s.ctx.tenantId, j.asset_id, now)) started++;
    else await s.update("photos_job", { asset_id: j.asset_id, kind: PIPELINE }, { state: j.state, updated_at: j.updated_at });
  }
  return started;
}

export async function handleRetry(request: Request, env: Env, org: string, actorId: string, requestId: string, now = Date.now()): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = ((await request.json().catch(() => null)) ?? {}) as { libraryId?: unknown; assetIds?: unknown };
  if (b.libraryId !== undefined && !(typeof b.libraryId === "string" && LIBRARY_RE.test(b.libraryId))) return errorResponse("validation_failed", "libraryId: a library id", 400, requestId);
  if (b.assetIds !== undefined && !(Array.isArray(b.assetIds) && b.assetIds.length <= PER_CALL && b.assetIds.every((i) => typeof i === "string" && ASSET_RE.test(i)))) {
    return errorResponse("validation_failed", `assetIds: up to ${PER_CALL} asset ids`, 400, requestId);
  }
  const { s } = o;
  const mine = [...o.viewer.libraries].filter(([l, role]) => role !== "viewer" && (b.libraryId === undefined || l === b.libraryId)).map(([l]) => l);
  const where = { kind: PIPELINE, library_id: { in: mine }, ...(b.assetIds ? { asset_id: { in: b.assetIds as string[] } } : {}) };
  const jobs = await dueJobs(s, where, now);
  const videos = await s.update("photos_media_job", { library_id: { in: mine }, ...(b.assetIds ? { asset_id: { in: b.assetIds as string[] } } : {}), state: "failed" }, { state: "pending", attempts: 0, reason: null, updated_at: now });
  const started = (await rerun(env, s, jobs, now)) + videos;
  return successResponse({ started, more: jobs.length === PER_CALL }, requestId);
}

async function dueJobs(s: IndexScope, where: Record<string, string | { in: string[] } | { lt: number }>, now: number): Promise<JobRow[]> {
  const failed = await s.select<JobRow>("photos_job", { ...where, state: "failed" }, { orderBy: [["updated_at", "asc"]], limit: PER_CALL });
  if (failed.length === PER_CALL) return failed;
  return [...failed, ...(await s.select<JobRow>("photos_job", { ...where, state: { in: ["pending", "running"] }, updated_at: { lt: now - STUCK_MS } }, { limit: PER_CALL - failed.length }))];
}

/** RAW files read before this may have half their height (PXA-3); this is after the fix is on prod. */
const SIZES_FIXED_AT = Date.UTC(2026, 11, 24);
/** Every photo from before is long done by then, and the search for them can go. */
const LOOK_BACK_UNTIL = Date.UTC(2027, 2, 1);

/** Photos made ready by an older pipeline go through this one, once each, a hundred a day for each tenant. */
async function renewOutdated(env: Env, s: IndexScope, now: number): Promise<number> {
  if (now > LOOK_BACK_UNTIL) return 0;
  const old = await outdatedAssets(env, s.ctx, SIZES_FIXED_AT, PER_CALL);
  if (old.length === 0) return 0;
  // Its pictures stay until the new ones take their place.
  await s.atomically([
    s.insertManyStatement("photos_job", old.map((a) => ({ asset_id: a.id, kind: PIPELINE, library_id: a.library_id, state: "failed", attempts: 0, updated_at: now })), { skip: true }),
    s.updateStatement("photos_asset", { id: { in: old.map((a) => a.id) } }, { pipeline_state: "failed" }),
  ]);
  return rerun(env, s, await s.select<JobRow>("photos_job", { asset_id: { in: old.map((a) => a.id) }, kind: PIPELINE }), now);
}

/** Once a day: what failed or stopped is tried again, a few times. A provider that was down is the usual cause. */
export async function sweepJobs(env: Env, now = Date.now()): Promise<number> {
  let started = 0;
  for (const tenantId of await listTenantIds(env)) {
    const ctx = await contextForTenant(env, tenantId, "cron:jobs");
    if (!ctx) continue;
    const s = indexScope(env, ctx);
    started += await rerun(env, s, await dueJobs(s, { kind: PIPELINE, attempts: { lt: SWEEP_ATTEMPTS } }, now), now);
    started += await renewOutdated(env, s, now);
  }
  return started;
}
