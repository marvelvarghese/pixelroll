import type { MediaJob } from "@saas/contracts/photos";
import { readMetadata, sniff } from "@saas/media";
import { contextForTenant, indexScope, type IndexScope } from "@saas/photos-db";
import { AGENT_RE, isAgent } from "./ai/at-home.js";
import { sourcesOf } from "./assets.js";
import { change } from "./changes.js";
import { makeStills } from "./derive.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { bodyOf } from "./open.js";
import { heldOriginal } from "./original.js";
import { derivativeRows, writeMade, type Loaded } from "./pipeline.js";
import { makePlain } from "./plain-mp4.js";
import { serve } from "./serve.js";
import type { Sources } from "./storage-client.js";
import { fileDeletes } from "./trash.js";
import { MAX_UPLOAD } from "./upload.js";

// Work on videos too large for Cloudflare's own services (large-uploads design
// §4; PXU-9). Media Transformations takes under 100 MB, so such a video gets an
// icon and plays from its original, and a job waits here until something with
// ffmpeg takes it up: a home agent (the home-agent epic), which asks, so that
// nothing has to reach into anyone's home.
//
// Internal: api-edge calls these for a home agent (agents-facade.ts), having had
// storage-hub-worker say which tenant the agent belongs to.
//
//   POST …/media-jobs:claim            {max?}: jobs, each with a lease
//   POST …/media-jobs/{ast}:extend     {lease}: still at it
//   GET  …/media-jobs/{ast}/original   ?lease=, with a Range or whole
//   PUT  …/media-jobs/{ast}/still      ?lease=: a frame, JPEG, PNG or WebP; the thumbnail and preview are made from it here
//   PUT  …/media-jobs/{ast}/playback   ?lease=: an MP4 that plays everywhere
//   POST …/media-jobs/{ast}:complete   {lease}
//   POST …/media-jobs/{ast}:fail       {lease, reason, final?}

export const MEDIA_JOBS_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/media-jobs(?::(claim)|\/(ast_[0-9A-HJKMNP-TV-Z]{26})(?:\/(original|still|playback)|:(extend|complete|fail)))$/;

/** An agent that says nothing for this long is taken to be gone. */
export const LEASE_MS = 15 * 60_000;
const ATTEMPTS = 5;
const PER_CLAIM = 10;
const PAGES = 5;
const MAX_STILL = 20 * 1024 * 1024;
const LEASE_RE = /^[0-9a-f-]{36}$/;
const REASON_RE = /^[a-z0-9_]{1,60}$/;
/** What a machine is short of for now. It says nothing about the video, and costs it no try. */
const NOT_ITS_FAULT = new Set(["disk_full", "agent_stopped", "ffmpeg_missing"]);
/** While an original goes out, how often it is asked whether the agent still may have it. */
const ASK_EVERY_MS = 20_000;

interface JobRow {
  asset_id: string;
  library_id: string;
  state: "pending" | "running" | "failed";
  attempts: number;
  updated_at: number;
  lease: string | null;
  lease_until: number | null;
}
type Asset = Loaded["asset"] & { width: number | null; height: number | null; duration_ms: number | null; pipeline_state: string };

const key = (assetId: string) => ({ asset_id: assetId });

async function claim(request: Request, s: IndexScope, requestId: string, now: number): Promise<Response> {
  const { max } = await bodyOf(request);
  const most = Number.isInteger(max) ? Math.min(PER_CLAIM, Math.max(1, max as number)) : 1;
  const out: MediaJob[] = [];
  // Those of videos in the trash, or being run again, are passed over and put behind the others for the
  // next claim. In this one they are known by name: a job as new as this claim is no later than they are.
  const passed = new Set<string>();
  for (let page = 0; page < PAGES && out.length < most; page++) {
    const next = async (where: Parameters<typeof s.select>[1], n: number) => (await s.select<JobRow>("photos_media_job", where, { orderBy: [["updated_at", "asc"]], limit: n + passed.size })).filter((j) => !passed.has(j.asset_id)).slice(0, n);
    const jobs = await next({ state: "running", lease_until: { lt: now } }, PER_CLAIM);
    if (jobs.length < PER_CLAIM) jobs.push(...(await next({ state: "pending" }, PER_CLAIM - jobs.length)));
    if (jobs.length === 0) break;
    const assets = new Map((await s.select<Asset>("photos_asset", { id: { in: jobs.map((j) => j.asset_id) }, trashed_at: null, pipeline_state: "done" })).map((a) => [a.id, a]));
    const before = passed.size;
    for (const j of jobs) {
      const a = assets.get(j.asset_id);
      const was = { ...key(j.asset_id), state: j.state, lease: j.lease, updated_at: j.updated_at };
      if (!a) {
        passed.add(j.asset_id);
        await s.update("photos_media_job", was, { state: "pending", lease: null, lease_until: null, updated_at: now });
        continue;
      }
      if (j.attempts >= ATTEMPTS) {
        await s.update("photos_media_job", was, { state: "failed", reason: "agent_lost", lease: null, lease_until: null, updated_at: now });
        continue;
      }
      if (out.length >= most) break;
      const lease = crypto.randomUUID();
      // Two agents may ask at once: the row goes to the one whose update finds it as it was.
      const won = await s.update("photos_media_job", was, { state: "running", attempts: j.attempts + 1, lease, lease_until: now + LEASE_MS, reason: null, updated_at: now });
      if (won) out.push({ assetId: a.id, lease, leaseUntil: new Date(now + LEASE_MS).toISOString(), mime: a.mime, sizeBytes: a.size_bytes, checksum: a.checksum_sha1, width: a.width, height: a.height, durationMs: a.duration_ms, wants: ["still", "playback"], maxPlaybackBytes: MAX_UPLOAD });
    }
    if (passed.size === before) break;
  }
  return successResponse(out, requestId);
}

/** `body`, until `may` says no. */
function asLongAs(may: () => Promise<boolean>, body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let asked = Date.now();
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, ctl) {
        if (Date.now() - asked >= ASK_EVERY_MS) {
          if (!(await may())) throw new Error("the agent was revoked");
          asked = Date.now();
        }
        ctl.enqueue(chunk);
      },
    }),
  );
}

/** A request's body; null when it is more than `limit`, of which no more is read. */
async function upTo(limit: number, body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const from = body?.getReader();
  for (let r = await from?.read(); r && !r.done; r = await from!.read()) {
    if ((n += r.value.byteLength) > limit) {
      await from!.cancel().catch(() => undefined);
      return null;
    }
    parts.push(r.value);
  }
  const all = new Uint8Array(n);
  for (let i = 0, at = 0; i < parts.length; at += parts[i++]!.byteLength) all.set(parts[i]!, at);
  return all;
}

const lost = (requestId: string): Response => errorResponse("lease_lost", "This job is no longer yours", 409, requestId);

/** The asset, for whoever holds its job; a file that was replaced or thrown away meanwhile is nobody's job. */
async function held(s: IndexScope, assetId: string, lease: unknown, requestId: string, now: number): Promise<(Loaded & { from: Sources }) | Response> {
  const gone = () => lost(requestId);
  if (typeof lease !== "string" || !LEASE_RE.test(lease)) return gone();
  const job = await s.first<JobRow>("photos_media_job", { ...key(assetId), state: "running", lease });
  if (!job || (job.lease_until ?? 0) < now) return gone();
  const asset = await s.first<Asset>("photos_asset", { id: assetId, trashed_at: null, pipeline_state: "done" });
  if (!asset) return gone();
  const from = (await sourcesOf(s, [assetId])).get(assetId)!;
  if (from.replicas.length === 0 && !from.shards) return errorResponse("not_found", "No copy of this video can be read now", 404, requestId);
  return { asset, from, beside: [...new Set((from.replicas.length ? from.replicas : from.shards!.pieces.slice(0, 2)).map((r) => r.connectionId))] };
}

export async function handleMediaJobs(request: Request, env: Env, m: RegExpExecArray, requestId: string, now = Date.now()): Promise<Response> {
  const [, tenantId, claims, id, part, act] = m as unknown as [string, string, string | undefined, string | undefined, string | undefined, string | undefined];
  const ctx = await contextForTenant(env, tenantId, "internal:media-jobs");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const s = indexScope(env, ctx);
  const method = part === "original" ? "GET" : part ? "PUT" : "POST";
  if (request.method !== method) return errorResponse("unsupported", "Method not allowed", 405, requestId);
  if (claims) return claim(request, s, requestId, now);
  const assetId = id!;
  // Which agent is api-edge's word. It may be revoked while bytes are on their way.
  const agentId = AGENT_RE.exec(request.headers.get("x-agent-id") ?? "")?.[0];
  const may = async () => !agentId || (await isAgent(env, tenantId, agentId));

  if (act) {
    const { lease, reason, final } = await bodyOf(request);
    const l = await held(s, assetId, lease, requestId, now);
    if (l instanceof Response) return l;
    const mine = { ...key(assetId), lease: lease as string };
    if (act === "extend") {
      await s.update("photos_media_job", mine, { lease_until: now + LEASE_MS, updated_at: now });
      return successResponse({ leaseUntil: new Date(now + LEASE_MS).toISOString() }, requestId);
    }
    if (act === "fail") {
      const job = await s.first<JobRow>("photos_media_job", mine);
      const why = typeof reason === "string" && REASON_RE.test(reason) ? reason : "agent_failed";
      const free = NOT_ITS_FAULT.has(why);
      const attempts = Math.max(0, (job?.attempts ?? 0) - (free ? 1 : 0));
      const ends = !free && (final === true || attempts >= ATTEMPTS);
      await s.update("photos_media_job", mine, { state: ends ? "failed" : "pending", attempts, reason: why, lease: null, lease_until: null, updated_at: now });
      return successResponse({ again: !ends }, requestId);
    }
    if ((await s.count("photos_asset_media", { asset_id: assetId, still: "ready" })) === 0) return errorResponse("incomplete", "Send a still first, or say that it failed", 409, requestId);
    await s.delete("photos_media_job", mine);
    return successResponse({ done: true }, requestId);
  }

  const lease = new URL(request.url).searchParams.get("lease");
  const l = await held(s, assetId, lease, requestId, now);
  if (l instanceof Response) return l;
  if (part === "original") {
    const res = await serve(request, env, tenantId, { ...l.from, size: l.asset.size_bytes, type: l.asset.mime }, requestId);
    res.headers.set("cache-control", "no-store");
    return res.ok && res.body && agentId ? new Response(asLongAs(may, res.body), { status: res.status, headers: res.headers }) : res;
  }

  const limit = part === "still" ? MAX_STILL : MAX_UPLOAD;
  const tooLarge = () => errorResponse("payload_too_large", `At most ${limit} bytes`, 413, requestId);
  if (Number(request.headers.get("content-length") ?? 0) > limit) return tooLarge();
  const bytes = await upTo(limit, request.body);
  if (!bytes) return tooLarge();
  // Sending it took a while: what is written next goes over the files that are there.
  const again = await held(s, assetId, lease, requestId, Date.now());
  if (again instanceof Response) return again;
  if (!(await may())) return lost(requestId);
  const kind = sniff(bytes.subarray(0, 64));
  const wrong = (message: string) => errorResponse("unsupported_media_type", message, 415, requestId);

  if (part === "still") {
    if (kind !== "jpeg" && kind !== "png" && kind !== "webp") return wrong("A still is a JPEG, PNG or WebP");
    const made = await makeStills(env, heldOriginal(bytes, `image/${kind}`), null);
    if (made.still === "icon") return made.reason === "unavailable" ? errorResponse("internal_error", "Images is not available", 503, requestId) : wrong("This is not a picture that can be opened");
    const files = await writeMade(env, { tenantId, assetId }, again.beside, made.files, requestId);
    if (!(await commit(s, again, lease!, may, files, { still: "ready", reason: null }))) return lost(requestId);
    return successResponse({ still: "ready" }, requestId);
  }
  if (kind !== "mp4") return wrong("Playback is an MP4");
  if (!makePlain(bytes)) return wrong("Playback is a whole MP4, not in fragments, of picture and sound only");
  // What it says it is, and not what it was said to be: a browser will be given it.
  const meta = await readMetadata(heldOriginal(bytes, "video/mp4").source, "video/mp4").catch(() => null);
  if (!meta?.width || !meta.height || !/^avc[1-4]$/.test(meta.videoCodec ?? "")) return wrong("Playback is H.264 in an MP4");
  const files = await writeMade(env, { tenantId, assetId }, again.beside, [{ kind: "video_preview", mime: "video/mp4", width: meta.width, height: meta.height, bytes }], requestId);
  if (!(await commit(s, again, lease!, may, files, { playback: "preview" }))) return lost(requestId);
  return successResponse({ playback: "preview" }, requestId);
}

/**
 * The made files take the place of what was there, and every device hears of it.
 * False when the job was lost while they were written: of a video that was
 * deleted meanwhile, they are deleted too.
 */
async function commit(s: IndexScope, l: Loaded, lease: string, may: () => Promise<boolean>, files: Awaited<ReturnType<typeof writeMade>>, media: Record<string, string | null>): Promise<boolean> {
  const now = Date.now();
  const mine = await s.count("photos_media_job", { ...key(l.asset.id), state: "running", lease });
  const same = await s.count("photos_asset", { id: l.asset.id, checksum_sha1: l.asset.checksum_sha1 });
  const undo = async () => {
    if ((await s.count("photos_asset", { id: l.asset.id })) === 0) await s.atomically(fileDeletes(s, files.flatMap((f) => f.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: f.sizeBytes }))), now));
    return false;
  };
  if (!mine || !same || !(await may())) return undo();
  try {
    await s.atomically([
      ...(await derivativeRows(s, l.asset.id, files.map((f) => f.kind), files, now)),
      s.updateStatement("photos_asset_media", { asset_id: l.asset.id }, media),
      s.updateStatement("photos_asset", { id: l.asset.id }, { updated_at: now }),
      change(s, "asset", l.asset.id, "upsert", now, l.asset.library_id),
    ]);
  } catch (err) {
    // The rows name the asset, so the batch fails when it went a moment ago.
    if ((await s.count("photos_asset", { id: l.asset.id })) > 0) throw err;
    return undo();
  }
  return true;
}
