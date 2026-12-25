import type { StorageHealth } from "@saas/contracts/photos";
import { controlScope, indexScope, pingDb, repairCounts, resolveTenant } from "@saas/photos-db";
import { requireMember } from "./access.js";
import { AGENT_ML_RE, handleAgentMl } from "./agent-ml.js";
import { AGENT_SIDE_RE, AGENTS_RE, handleAgents, handleAgentSide } from "./agents.js";
import { CustodyError, oauthAvailable, startOAuth } from "./custody.js";
import { manifest, MANIFESTS, withAvailability } from "./manifests.js";
import { handleDryRun } from "./dry-run.js";
import { ledgerFor } from "./pool-ledger.js";
import { handleObject, OBJECT_RE } from "./objects.js";
import { handleProve, PROVE_RE } from "./prove.js";
import { handleReadFirst, READ_FIRST_RE } from "./read.js";
import { handleStore, STORE_RE } from "./store.js";
import { CONNECTIONS_RE, handleConnections } from "./connections.js";
import { FILES_RE, handleFiles, handleRefresh, REFRESH_RE } from "./files.js";
import { handleImportSource, IMPORT_SOURCE_RE } from "./import-source.js";
import { overLimit } from "./limits.js";
import { CONNECTION_RE, DRAIN_RE, handleConnection, handleDrain, handleReauth, handleTrashEmpty, REAUTH_RE, TRASH_EMPTY_RE } from "./manage.js";
import { handleProbe, handleProbes, PROBE_RE, PROBES_RE } from "./probe.js";
import { handleTransferAction, handleTransfers, TRANSFER_ACTION_RE, TRANSFERS_RE } from "./transfers.js";
import { handleUploadSession, UPLOAD_SESSION_RE } from "./uploads.js";
import { handlePool, handlePools, POOL_RE, POOLS_RE } from "./pools.js";
import { handlePolicies, handlePolicy, handlePolicyDryRun, NEW_POLICY_DRY_RUN_RE, POLICIES_RE, POLICY_DRY_RUN_RE, POLICY_RE } from "./policies.js";
import { handleRebalanceCancel, handleRebalances, POOL_REBALANCE_RE, REBALANCE_CANCEL_RE, REBALANCES_RE } from "./rebalance.js";
import { handleRepairs, REPAIRS_RE } from "./repairs.js";
import { handleScrub, handleScrubPage, handleScrubs, SCRUB_PAGE_RE, SCRUB_RE, SCRUBS_RE } from "./scrub.js";
import { wakeKeeper } from "./keeper.js";
import type { Actor } from "./connections.js";
import { handleTenantEnded, TENANT_ENDED_RE } from "./ended.js";
import type { Env } from "./env.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";

const HEALTH_RE = /^\/v1\/organizations\/([^/]+)\/storage\/health$/;
const DRY_RUN_RE = /^\/v1\/organizations\/([^/]+)\/storage\/placement:dry-run$/;
const PROVIDERS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/providers$/;
/** photos-worker: photos in the repair queue want looking at. */
const WAKE_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/placement:wake$/;

/** Placement's routes: who may use each, by method. Reading is for members, all else for owners and admins. */
type Handler = (request: Request, env: Env, org: string, id: string, actor: Actor, requestId: string) => Promise<Response>;
const PLACEMENT: [RegExp, Record<string, "read" | "manage">, Handler][] = [
  [POOLS_RE, { GET: "read", POST: "manage" }, (r, env, org, _id, actor, rid) => handlePools(r, env, org, actor, rid)],
  [POOL_RE, { GET: "read", PATCH: "manage", DELETE: "manage" }, handlePool],
  [POLICIES_RE, { GET: "read", POST: "manage" }, (r, env, org, _id, actor, rid) => handlePolicies(r, env, org, actor, rid)],
  [POLICY_RE, { GET: "read", PATCH: "manage", DELETE: "manage" }, handlePolicy],
  [POLICY_DRY_RUN_RE, { POST: "read" }, handlePolicyDryRun],
  [NEW_POLICY_DRY_RUN_RE, { POST: "read" }, (r, env, org, _id, actor, rid) => handlePolicyDryRun(r, env, org, null, actor, rid)],
  [SCRUBS_RE, { GET: "read", POST: "manage" }, (r, env, org, _id, actor, rid) => handleScrubs(r, env, org, actor, rid)],
  [SCRUB_RE, { GET: "read" }, (_r, env, org, id, actor, rid) => handleScrub(env, org, id, actor, rid)],
  [REBALANCES_RE, { GET: "read", POST: "manage" }, handleRebalances],
  [POOL_REBALANCE_RE, { POST: "manage" }, handleRebalances],
  [REBALANCE_CANCEL_RE, { POST: "manage" }, (_r, env, org, id, actor, rid) => handleRebalanceCancel(env, org, id, actor, rid)],
  [TRASH_EMPTY_RE, { POST: "manage" }, (_r, env, org, id, actor, rid) => handleTrashEmpty(env, org, id, actor, rid)],
  [REPAIRS_RE, { GET: "read" }, (r, env, org, _id, actor, rid) => handleRepairs(r, env, org, actor, rid)],
];
const CONNECT_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/([a-z0-9-]{1,40}):connect$/;

/** Per-tenant counts for storage health: connections, copies at risk, the last scrub. Throws when they cannot be had: that is not none. */
async function tenantCounts(env: Env, org: string, actorId: string): Promise<Pick<StorageHealth, "connections" | "replicas" | "repairs" | "lastScrub">> {
  const ctx = await resolveTenant(env, org, actorId);
  // Photos were never set up here, so there is nothing to count.
  if (!ctx) return { connections: { total: 0, tripped: 0 }, replicas: { underReplicated: 0, lastCopy: 0, lost: 0 }, repairs: { waiting: 0, byReason: {} }, lastScrub: null };
  const c = controlScope(env, ctx);
  const i = indexScope(env, ctx);
  const [total, tripped, under, lastCopy, lost, byReason, last] = await Promise.all([
    c.count("storage_connection", { state: { not: "removed" } }),
    c.count("storage_connection", { breaker: "open" }),
    i.count("photos_asset", { replica_state: "under", trashed_at: null }),
    i.count("photos_asset", { replica_state: "last_copy", trashed_at: null }),
    i.count("photos_asset", { replica_state: "lost", trashed_at: null }),
    repairCounts(env, ctx),
    c.first<Record<string, number | string>>("storage_scrub_run", {}, { orderBy: [["started_at", "desc"]] }),
  ]);
  return {
    connections: { total, tripped },
    replicas: { underReplicated: under, lastCopy, lost },
    repairs: { waiting: Object.values(byReason).reduce((n, x) => n + x, 0), byReason },
    lastScrub: last
      ? { kind: String(last.kind), startedAt: new Date(Number(last.started_at)).toISOString(), checked: Number(last.checked), missing: Number(last.missing), mismatch: Number(last.mismatch), repaired: Number(last.repaired) }
      : null,
  };
}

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

  // A home agent, which api-edge lets through with nothing but its token.
  const agent = AGENT_SIDE_RE.exec(url.pathname);
  if (agent) return handleAgentSide(request, env, agent, requestId);

  // Callers: api-edge (sets the actor) and photos-worker (identifies itself
  // and has already checked membership). Anything else is refused.
  const actorId = request.headers.get("x-actor-subject-id");
  const internal = request.headers.get("x-internal-actor");
  if (!actorId && !internal) return errorResponse("unauthenticated", "Missing actor", 401, requestId);

  // Internal object routes: photos-worker only (never forwarded by the edge).
  if (internal === "photos-worker") {
    const obj = OBJECT_RE.exec(url.pathname);
    if (obj) return handleObject(request, env, obj[1]!, obj[2]!, requestId);
    const src = IMPORT_SOURCE_RE.exec(url.pathname);
    if (src) return handleImportSource(request, env, src[1]!, src[2]!, src[3]!, requestId);
    const ml = AGENT_ML_RE.exec(url.pathname);
    if (ml) return handleAgentMl(request, env, ml, requestId);
    const st = STORE_RE.exec(url.pathname);
    if (st) return handleStore(request, env, st[1]!, st[2]!, requestId);
    const up = UPLOAD_SESSION_RE.exec(url.pathname);
    if (up) return handleUploadSession(request, env, up[1]!, up[2]!, up[3], requestId);
    const ended = TENANT_ENDED_RE.exec(url.pathname);
    if (ended) return handleTenantEnded(request, env, ended[1]!, requestId);
    const wake = WAKE_RE.exec(url.pathname);
    if (wake) {
      if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      const { survey } = ((await request.json().catch(() => null)) ?? {}) as { survey?: unknown };
      await wakeKeeper(env, wake[1]!, typeof survey === "string" ? { survey } : {});
      return successResponse({ woken: true }, requestId);
    }
    const scrub = SCRUB_PAGE_RE.exec(url.pathname);
    if (scrub) {
      if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      return handleScrubPage(request, env, scrub[1]!, requestId);
    }
    const proof = PROVE_RE.exec(url.pathname);
    if (proof) {
      if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
      return handleProve(request, env, proof[1]!, requestId);
    }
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
    const counts = await tenantCounts(env, health[1]!, actorId ?? "internal").catch((err: unknown) => {
      console.warn(JSON.stringify({ level: "warn", msg: "storage.health_not_counted", requestId, error: err instanceof Error ? err.name : "unknown" }));
      return null;
    });
    const data: StorageHealth = {
      service: "storage-hub-worker",
      environment: env.ENVIRONMENT,
      status: controlShard.ok && poolLedger.ok && counts ? "ok" : "degraded",
      controlShard,
      poolLedger,
      ...(counts ?? { connections: null, replicas: null, repairs: null, lastScrub: null }),
    };
    return successResponse(data, requestId);
  }

  const providers = PROVIDERS_RE.exec(url.pathname);
  if (providers && actorId) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, providers[1]!, requestId);
    if (denied) return denied;
    return successResponse(withAvailability(MANIFESTS, await oauthAvailable(env.INTEGRATIONS_WORKER, requestId)), requestId);
  }

  const dry = DRY_RUN_RE.exec(url.pathname);
  if (dry && actorId) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, dry[1]!, requestId);
    if (denied) return denied;
    return handleDryRun(env, dry[1]!, actorId, await request.json().catch(() => null), requestId);
  }

  const agents = AGENTS_RE.exec(url.pathname);
  if (agents && actorId) {
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, agents[1]!, requestId, request.method === "GET" ? "read" : "manage");
    if (denied) return denied;
    return handleAgents(request, env, agents, { ...actor, email: request.headers.get("x-actor-email") || null }, requestId);
  }

  for (const [ROUTE_RE, needs, handle] of actorId ? PLACEMENT : []) {
    const m = ROUTE_RE.exec(url.pathname);
    if (!m) continue;
    const need = needs[request.method];
    if (!need) return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId!, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, m[1]!, requestId, need);
    if (denied) return denied;
    return handle(request, env, m[1]!, m[2] ?? "", { ...actor, email: request.headers.get("x-actor-email") || null }, requestId);
  }

  const conns = CONNECTIONS_RE.exec(url.pathname);
  if (conns && actorId) {
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, conns[1]!, requestId, request.method === "GET" ? "read" : "manage");
    if (denied) return denied;
    return handleConnections(request, env, conns[1]!, { ...actor, email: request.headers.get("x-actor-email") || null }, requestId);
  }
  const conn = CONNECTION_RE.exec(url.pathname);
  if (conn && actorId) {
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, conn[1]!, requestId, request.method === "GET" ? "read" : "manage");
    if (denied) return denied;
    return handleConnection(request, env, conn[1]!, conn[2]!, { ...actor, email: request.headers.get("x-actor-email") || null }, requestId);
  }

  const reauth = REAUTH_RE.exec(url.pathname);
  const drain = DRAIN_RE.exec(url.pathname);
  const act = reauth ?? drain;
  if (act && actorId) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, act[1]!, requestId, "manage");
    if (denied) return denied;
    const person = { ...actor, email: request.headers.get("x-actor-email") || null };
    return reauth ? handleReauth(request, env, act[1]!, act[2]!, person, requestId) : handleDrain(env, act[1]!, act[2]!, person, requestId);
  }

  const action = TRANSFER_ACTION_RE.exec(url.pathname);
  const transfers = action ?? TRANSFERS_RE.exec(url.pathname);
  if (transfers && actorId) {
    if (action && request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    // Reading the list too: it names files, as browsing does.
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, transfers[1]!, requestId, "manage");
    if (denied) return denied;
    const person = { ...actor, email: request.headers.get("x-actor-email") || null };
    return action ? handleTransferAction(env, action[1]!, action[2]!, action[3] as "cancel" | "retry", person, requestId) : handleTransfers(request, env, transfers[1]!, person, requestId);
  }

  const refresh = REFRESH_RE.exec(url.pathname);
  const files = refresh ?? FILES_RE.exec(url.pathname);
  if (files && actorId) {
    if (request.method !== (refresh ? "POST" : "GET")) return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, files[1]!, requestId, "manage");
    if (denied) return denied;
    return refresh ? handleRefresh(request, env, files[1]!, files[2]!, actorId, requestId) : handleFiles(request, env, files[1]!, files[2]!, actorId, requestId);
  }

  const probe = PROBE_RE.exec(url.pathname);
  if (probe && actorId) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, probe[1]!, requestId, "manage");
    if (denied) return denied;
    return handleProbe(env, probe[1]!, probe[2]!, actorId, requestId);
  }

  const probes = PROBES_RE.exec(url.pathname);
  if (probes && actorId) {
    if (request.method !== "GET") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, probes[1]!, requestId);
    if (denied) return denied;
    return handleProbes(env, probes[1]!, probes[2]!, actorId, requestId);
  }

  const connect = CONNECT_RE.exec(url.pathname);
  if (connect && actorId) {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const org = connect[1]!;
    const actor = { id: actorId, type: request.headers.get("x-actor-subject-type") ?? "user" };
    const denied = await requireMember(env.MEMBERSHIP_WORKER, actor, org, requestId, "manage");
    if (denied) return denied;
    const m = manifest(connect[2]!);
    if (m?.connect !== "oauth") return errorResponse("validation_failed", "Not a provider that connects by sign-in", 400, requestId);
    const body = ((await request.json().catch(() => null)) ?? {}) as { returnTo?: unknown; access?: unknown; reconnect?: unknown };
    if (body.access !== undefined && !m.access.some((a) => a.id === body.access)) return errorResponse("validation_failed", `access is ${m.access.map((a) => a.id).join(" or ")}`, 400, requestId);
    // Better said before the sign-in than after it. Reconnecting adds none.
    const ctx = body.reconnect === true ? null : await resolveTenant(env, org, actorId);
    const refused = ctx && (await overLimit(env, ctx, actorId, requestId));
    if (refused) return refused;
    try {
      const out = await startOAuth(
        env.INTEGRATIONS_WORKER,
        m.id,
        org,
        actorId,
        { returnTo: typeof body.returnTo === "string" ? body.returnTo : "/storage/connections", ...(typeof body.access === "string" ? { access: body.access } : {}) },
        requestId,
      );
      return successResponse(out, requestId);
    } catch (err) {
      if (err instanceof CustodyError) return errorResponse(err.code, err.message, err.status, requestId);
      throw err;
    }
  }

  return errorResponse("not_found", `Route not found: ${url.pathname}`, 404, requestId);
}
