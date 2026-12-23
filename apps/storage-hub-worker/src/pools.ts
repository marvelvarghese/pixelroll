import type { StoragePool } from "@saas/contracts/placement";
import { agreed, complianceDays, controlScope, newId, type CompliancePolicy, type TenantContext } from "@saas/photos-db";
import { audit } from "./alerts.js";
import { tenant, type Actor } from "./connections.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { wakeKeeper } from "./keeper.js";
import { limitsOf } from "./limits.js";
import { CANNOT_LOCK, canLock } from "./lock.js";
import { layoutOf, STRATEGIES, type PolicyRules, type Strategy } from "./placement.js";

// Pools (placement design §2): connections a policy's rule can name together,
// and how one is chosen among them. A connection can be in several.
//
//   GET|POST            …/storage/pools
//   GET|PATCH|DELETE    …/storage/pools/{pol}   {name, strategy, connectionIds, acceptCompliance?, acceptedPolicies?}
//
// Changing a pool moves nothing by itself. What a rule then still lacks is
// copied; what it no longer names stays until a rebalance.

export const POOLS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/pools$/;
export const POOL_RE = /^\/v1\/organizations\/([^/]+)\/storage\/pools\/(pol_[0-9A-HJKMNP-TV-Z]{26})$/;
const MAX_POOLS = 50;

interface PoolRow {
  id: string;
  name: string;
  strategy: Strategy;
  created_at: number;
}

async function wire(env: Env, ctx: TenantContext, where: { id?: string } = {}): Promise<StoragePool[]> {
  const scope = controlScope(env, ctx);
  const [rows, members, live] = await Promise.all([
    scope.select<PoolRow>("storage_pool", where, { orderBy: [["created_at", "asc"]] }),
    scope.select<{ pool_id: string; connection_id: string }>("storage_pool_member", where.id ? { pool_id: where.id } : {}, { orderBy: [["connection_id", "asc"]] }),
    scope.select<{ id: string }>("storage_connection", { state: { not: "removed" } }, { columns: ["id"] }),
  ]);
  const there = new Set(live.map((c) => c.id));
  return rows.map((r) => ({
    id: r.id, name: r.name, strategy: r.strategy, createdAt: new Date(r.created_at).toISOString(),
    connectionIds: members.filter((m) => m.pool_id === r.id && there.has(m.connection_id)).map((m) => m.connection_id),
  }));
}

/** The policies whose rules name a pool: for copies, for shards or to lock in. */
async function usedBy(env: Env, ctx: TenantContext, poolId: string): Promise<{ id: string; name: string; locks: boolean; /** For so many days there nobody can take it off. */ compliance: CompliancePolicy | null }[]> {
  const rows = await controlScope(env, ctx).select<{ id: string; name: string; version: number; rules: string }>("storage_policy", {}, { columns: ["id", "name", "version", "rules"] });
  return rows.flatMap(({ id, name, version, rules: json }) => {
    const { rules } = JSON.parse(json) as PolicyRules;
    if (!rules.some((x) => x.copies.some((c) => c.pool === poolId) || x.erasure?.pool === poolId || x.lock?.pool === poolId)) return [];
    const days = complianceDays(json, poolId);
    return [{ id, name, locks: rules.some((x) => x.lock?.pool === poolId), compliance: days === null ? null : { id, name, version, days } }];
  });
}

interface Input {
  name?: string;
  strategy?: Strategy;
  connectionIds?: string[];
}

async function read(env: Env, ctx: TenantContext, b: Record<string, unknown>, all: boolean): Promise<Input | { fields: Record<string, string[]> }> {
  const out: Input = {};
  const fields: Record<string, string[]> = {};
  if (b.name !== undefined || all) {
    if (typeof b.name === "string" && b.name.trim() && b.name.trim().length <= 80) out.name = b.name.trim();
    else fields.name = ["1 to 80 characters"];
  }
  if (b.strategy !== undefined) {
    if (STRATEGIES.includes(b.strategy as Strategy)) out.strategy = b.strategy as Strategy;
    else fields.strategy = [`One of ${STRATEGIES.join(", ")}`];
  }
  if (b.connectionIds !== undefined || all) {
    const { perPool } = limitsOf(env);
    const ids = b.connectionIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > perPool || !ids.every((i) => typeof i === "string")) fields.connectionIds = [`1 to ${perPool} connections`];
    else {
      const unique = [...new Set(ids as string[])];
      if ((await controlScope(env, ctx).count("storage_connection", { id: { in: unique }, state: { not: "removed" } })) !== unique.length) fields.connectionIds = ["Connections of this workspace"];
      else out.connectionIds = unique;
    }
  }
  return Object.keys(fields).length ? { fields } : out;
}

const bodyOf = async (request: Request): Promise<Record<string, unknown>> => {
  const b: unknown = await request.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
};

export async function handlePools(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  if (request.method === "GET") return successResponse(await wire(env, ctx), requestId);
  const scope = controlScope(env, ctx);
  const v = await read(env, ctx, await bodyOf(request), true);
  if ("fields" in v) return errorResponse("validation_failed", "Invalid pool", 400, requestId, { fields: v.fields });
  if ((await scope.count("storage_pool")) >= MAX_POOLS) return errorResponse("quota_exceeded", `A workspace has up to ${MAX_POOLS} pools`, 409, requestId);
  const now = Date.now();
  const id = newId("pol", now);
  await scope.atomically([
    scope.insertStatement("storage_pool", { id, name: v.name!, strategy: v.strategy ?? "rendezvous", created_at: now }),
    scope.insertManyStatement("storage_pool_member", v.connectionIds!.map((connection_id) => ({ pool_id: id, connection_id }))),
  ]);
  await audit(env, ctx, "storage.pool.created", { kind: "storage_pool", id, label: v.name! }, `Storage pool "${v.name}" added`, { actor, requestId });
  return successResponse((await wire(env, ctx, { id }))[0]!, requestId, 201);
}

export async function handlePool(request: Request, env: Env, org: string, id: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const [pool] = await wire(env, ctx, { id });
  if (!pool) return errorResponse("not_found", "No such pool", 404, requestId);
  if (request.method === "GET") return successResponse(pool, requestId);
  const scope = controlScope(env, ctx);
  const subject = { kind: "storage_pool", id, label: pool.name };
  if (request.method === "DELETE") {
    const policies = (await usedBy(env, ctx, id)).map((p) => ({ id: p.id, name: p.name }));
    if (policies.length) return errorResponse("pool_in_use", `"${pool.name}" is named by ${policies.map((p) => `"${p.name}"`).join(", ")}`, 409, requestId, { policies });
    await scope.atomically([scope.deleteStatement("storage_pool_member", { pool_id: id }), scope.deleteStatement("storage_pool", { id })]);
    await audit(env, ctx, "storage.pool.removed", subject, `Storage pool "${pool.name}" removed`, { actor, requestId });
    return successResponse({ id, deleted: true }, requestId);
  }
  const b = await bodyOf(request);
  const v = await read(env, ctx, b, false);
  if ("fields" in v) return errorResponse("validation_failed", "Invalid pool", 400, requestId, { fields: v.fields });
  // Where photos go decides which of them are locked, and in which bucket.
  const elsewhere = (v.strategy !== undefined && v.strategy !== pool.strategy) || (v.connectionIds !== undefined && [...v.connectionIds].sort().join() !== [...pool.connectionIds].sort().join());
  if (elsewhere) {
    const locking = (await usedBy(env, ctx, id)).filter((p) => p.locks);
    const names = (list: { name: string }[]) => list.map((p) => `"${p.name}"`).join(", ");
    // A lock must not end without a word: photos added from now on would have none.
    if (locking.length && v.connectionIds) {
      const can = await canLock(env, ctx, await layoutOf(env, ctx), v.connectionIds, requestId);
      if (can !== "yes") return errorResponse("policy_invalid", `${names(locking)} locks photos in "${pool.name}", and ${CANNOT_LOCK[can]}`, 400, requestId, { problems: [{ at: "connectionIds", problem: CANNOT_LOCK[can] }], policies: locking.map((p) => ({ id: p.id, name: p.name })) });
    }
    const policies = locking.flatMap((p) => p.compliance ?? []);
    const said = agreed(b, policies);
    if (said === "changed") return errorResponse("conflict", "What these policies lock was changed meanwhile; look at it again", 409, requestId, { policies });
    if (said === "ask") {
      return errorResponse("confirmation_required", `${names(policies)} locks photos in "${pool.name}" so that nobody can delete them before their days are over, and this changes which photos and where. The storage has to be paid for until then. Send acceptCompliance: true if that is what you want`, 409, requestId, { policies });
    }
  }
  const patch = { ...(v.name === undefined ? {} : { name: v.name }), ...(v.strategy === undefined ? {} : { strategy: v.strategy }) };
  const statements = [
    ...(Object.keys(patch).length ? [scope.updateStatement("storage_pool", { id }, patch)] : []),
    ...(v.connectionIds ? [scope.deleteStatement("storage_pool_member", { pool_id: id }), scope.insertManyStatement("storage_pool_member", v.connectionIds.map((connection_id) => ({ pool_id: id, connection_id })))] : []),
  ];
  if (statements.length) {
    await scope.atomically(statements);
    await audit(env, ctx, "storage.pool.updated", subject, `Storage pool "${pool.name}" changed`, { actor, requestId, payload: { changed: Object.keys(v) } });
    if (v.connectionIds && (await usedBy(env, ctx, id)).length) await wakeKeeper(env, ctx.tenantId, { survey: "pool_changed" });
  }
  return successResponse((await wire(env, ctx, { id }))[0]!, requestId);
}
