import type { Env } from "./env.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";
import { probeImages, probeMedia, probeShard, probeStorageHub } from "./probes.js";
import { handleBench, handleThumb } from "./thumbs.js";
import { handleLoad, handleStats, handleVectorQuery, handleVectors } from "./sizing.js";

const HEALTH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/health$/;
const SPIKE_PIPELINE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/spike\/pipeline(?:\/([^/]+))?$/;
const SPIKE_THUMB_RE = /^\/v1\/organizations\/([^/]+)\/photos\/spike\/thumbs\/(\d{1,9})$/;
const SPIKE_BENCH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/spike\/thumbs:bench$/;
const SPIKE_SIZING_RE = /^\/v1\/organizations\/[^/]+\/photos\/spike\/sizing:(load|stats|vectors|vquery)$/;
const INSTANCE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);

  if (url.pathname === "/health") {
    return successResponse({ service: "photos-worker", environment: env.ENVIRONMENT }, requestId);
  }

  // Reached only through api-edge, which authenticates and sets the actor.
  const actor = request.headers.get("x-actor-subject-id");
  if (!actor) return errorResponse("unauthenticated", "Missing actor", 401, requestId);

  const health = HEALTH_RE.exec(url.pathname);
  if (health) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const org = health[1]!;
    const [shard, images, storageHub] = await Promise.all([
      probeShard(env),
      probeImages(env),
      probeStorageHub(env, org, requestId),
    ]);
    const media = probeMedia(env);
    const workflow = { bound: Boolean(env.ASSET_PIPELINE), ok: Boolean(env.ASSET_PIPELINE) };
    const ok = shard.ok && images.ok && media.ok && workflow.ok && storageHub.ok;
    return successResponse(
      {
        service: "photos-worker",
        environment: env.ENVIRONMENT,
        status: ok ? "ok" : "degraded",
        checks: { indexShard: shard, images, media, workflow, storageHub },
      },
      requestId,
    );
  }

  const spike = SPIKE_PIPELINE_RE.exec(url.pathname);
  if (spike) {
    if (!env.ASSET_PIPELINE) return errorResponse("internal_error", "Pipeline not bound", 503, requestId);
    const org = spike[1]!;
    const instanceId = spike[2];
    if (!instanceId && request.method === "POST") {
      const instance = await env.ASSET_PIPELINE.create({ params: { org, requestedBy: actor } });
      return successResponse({ id: instance.id, status: await instance.status() }, requestId, 201);
    }
    if (instanceId && request.method === "GET") {
      if (!INSTANCE_ID_RE.test(instanceId)) return errorResponse("bad_request", "Invalid instance id", 400, requestId);
      try {
        const instance = await env.ASSET_PIPELINE.get(instanceId);
        return successResponse({ id: instance.id, status: await instance.status() }, requestId);
      } catch {
        return errorResponse("not_found", "No such pipeline instance", 404, requestId);
      }
    }
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const thumb = SPIKE_THUMB_RE.exec(url.pathname);
  if (thumb) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    return handleThumb(env, thumb[1]!, Number(thumb[2]), url.searchParams.get("size"), requestId);
  }

  const bench = SPIKE_BENCH_RE.exec(url.pathname);
  if (bench) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    return handleBench(env, bench[1]!, await request.json().catch(() => ({})), requestId);
  }

  const sizing = SPIKE_SIZING_RE.exec(url.pathname);
  if (sizing) {
    const op = sizing[1];
    const runs = Number(url.searchParams.get("runs") ?? 20);
    const tenant = url.searchParams.get("tenant") ?? "";
    try {
      if (op === "load" && request.method === "POST") return await handleLoad(env, await request.json().catch(() => ({})), requestId);
      if (op === "vectors" && request.method === "POST") return await handleVectors(env, await request.json().catch(() => ({})), requestId);
      if (op === "stats" && request.method === "GET") return await handleStats(env, tenant, runs, requestId);
      if (op === "vquery" && request.method === "GET") return await handleVectorQuery(env, tenant, runs, requestId);
    } catch (err) {
      return errorResponse("internal_error", String(err), 500, requestId);
    }
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
}
