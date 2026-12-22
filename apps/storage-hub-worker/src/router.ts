import type { StorageHealth } from "@saas/contracts/photos";
import { pingDb } from "@saas/photos-db";
import { requireMember } from "./access.js";
import { CustodyError, startGoogleDrive } from "./custody.js";
import { MANIFESTS } from "./manifests.js";
import { handleDryRun } from "./dry-run.js";
import { ledgerFor } from "./pool-ledger.js";
import { handleObject, handleReadFirst, OBJECT_RE, READ_FIRST_RE } from "./objects.js";
import type { Env } from "./env.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";

const HEALTH_RE = /^\/v1\/organizations\/([^/]+)\/storage\/health$/;
const DRY_RUN_RE = /^\/v1\/organizations\/([^/]+)\/storage\/placement:dry-run$/;
const PROVIDERS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/providers$/;
const GDRIVE_CONNECT_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/google-drive:connect$/;

async function ledgerProbe(env: Env) {
  if (!env.POOL_LEDGER) return { bound: false, ok: false };
  const started = Date.now();
  try {
    await ledgerFor(env.POOL_LEDGER, "health", "probe").call({ op: "ping" });
    return { bound: true, ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

async function controlProbe(env: Env) {
  if (!env.DB_CONTROL) return { bound: false, ok: false };
  try {
    return { bound: true, ok: true, latencyMs: await pingDb(env.DB_CONTROL) };
  } catch (err) {
    return { bound: true, ok: false, error: String(err) };
  }
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = requestIdOf(request);

  if (url.pathname === "/health") {
    return successResponse({ service: "storage-hub-worker", environment: env.ENVIRONMENT }, requestId);
  }

  // Callers: api-edge (sets the actor) and photos-worker (identifies itself
  // and has already checked membership). Anything else is refused.
  const actorId = request.headers.get("x-actor-subject-id");
  const internal = request.headers.get("x-internal-actor");
  if (!actorId && !internal) return errorResponse("unauthenticated", "Missing actor", 401, requestId);

  // Internal object routes: photos-worker only (never forwarded by the edge).
  if (internal === "photos-worker") {
    const obj = OBJECT_RE.exec(url.pathname);
    if (obj) return handleObject(request, env, obj[1]!, obj[2]!, requestId);
    const rf = READ_FIRST_RE.exec(url.pathname);
    if (rf) {
      if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      return handleReadFirst(request, env, rf[1]!, requestId);
    }
  }

  const health = HEALTH_RE.exec(url.pathname);
  if (health) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    if (actorId) {
      const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
      const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, health[1]!, requestId);
      if (denied) return denied;
    }
    const [controlShard, poolLedger] = await Promise.all([controlProbe(env), ledgerProbe(env)]);
    // Connections and replicas are counted per tenant once PX3 adds them.
    const data: StorageHealth = {
      service: "storage-hub-worker",
      environment: env.ENVIRONMENT,
      status: controlShard.ok && poolLedger.ok ? "ok" : "degraded",
      controlShard,
      poolLedger,
      connections: { total: 0, tripped: 0 },
      replicas: { underReplicated: 0, lastCopy: 0 },
    };
    return successResponse(data, requestId);
  }

  const providers = PROVIDERS_RE.exec(url.pathname);
  if (providers && actorId) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, providers[1]!, requestId);
    if (denied) return denied;
    return successResponse(MANIFESTS, requestId);
  }

  const dry = DRY_RUN_RE.exec(url.pathname);
  if (dry && actorId) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, dry[1]!, requestId);
    if (denied) return denied;
    return handleDryRun(env, dry[1]!, actorId, await request.json().catch(() => null), requestId);
  }

  const gdrive = GDRIVE_CONNECT_RE.exec(url.pathname);
  if (gdrive && actorId) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const org = gdrive[1]!;
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, org, requestId);
    if (denied) return denied;
    const body = (await request.json().catch(() => ({}))) as { returnTo?: unknown };
    try {
      const out = await startGoogleDrive(env.INTEGRATIONS_WORKER, org, actorId, typeof body.returnTo === "string" ? body.returnTo : "/storage/connections", requestId);
      return successResponse(out, requestId);
    } catch (err) {
      if (err instanceof CustodyError) return errorResponse(err.code, err.message, err.status, requestId);
      throw err;
    }
  }

  return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
}
