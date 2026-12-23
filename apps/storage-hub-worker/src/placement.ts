import { controlScope, type TenantContext } from "@saas/photos-db";
import { groupsFor, WHOLE_COPIES, type CopyGroup, type PlacementConnection, type PolicyRules, type Pool, type Strategy } from "@saas/placement";
import { awaySince } from "./away.js";
import type { Env } from "./env.js";
import { usageOf } from "./connections.js";

// The world as placement sees it (packages/placement): a tenant's connections
// with what is used on them, its pools, and which policy each library follows.

export * from "@saas/placement";

/** Until a connection could be in several pools there was one ledger per tenant, and that is what keeps a byte from being given out twice. */
export const DEFAULT_POOL = "default";

interface ConnRow {
  id: string;
  provider: string;
  role: PlacementConnection["role"];
  state: PlacementConnection["state"];
  mode: PlacementConnection["mode"];
  breaker: PlacementConnection["breaker"];
  priority: number;
  cap_bytes: number | null;
  failure_domain: string;
  root_path: string;
}

export interface Layout {
  conns: PlacementConnection[];
  pools: ReadonlyMap<string, Pool>;
  /** By id. */
  policies: ReadonlyMap<string, PolicyRules>;
  defaultPolicyId: string | null;
  /** Whether each connection's bucket has Object Lock, where that is known. */
  lockable: Map<string, boolean>;
  /** The policy a library follows; null: by role. */
  policyOf(libraryId: string): PolicyRules | null;
}

export async function liveConnections(env: Env, ctx: TenantContext): Promise<PlacementConnection[]> {
  const scope = controlScope(env, ctx);
  const [rows, health, used] = await Promise.all([
    scope.select<ConnRow>("storage_connection", { state: { not: "removed" } }),
    scope.select<{ connection_id: string; latency_ms: number | null; tripped_at: number | null }>("storage_connection_health", {}, { columns: ["connection_id", "latency_ms", "tripped_at"] }),
    usageOf(env, ctx),
  ]);
  const latency = new Map(health.map((h) => [h.connection_id, h.latency_ms]));
  const tripped = new Map(health.map((h) => [h.connection_id, h.tripped_at]));
  const now = Date.now();
  return rows.map((r) => ({
    id: r.id,
    role: r.role,
    state: r.state,
    mode: r.mode,
    breaker: r.breaker,
    priority: r.priority,
    capBytes: r.cap_bytes,
    usedBytes: (used.get(r.id)?.usedBytes ?? 0) + (used.get(r.id)?.reservedBytes ?? 0),
    failureDomain: JSON.parse(r.failure_domain || "{}") as PlacementConnection["failureDomain"],
    // The ledger's, not the row's: it knows what was written since the reading.
    quotaUsed: used.get(r.id)?.full ? (used.get(r.id)!.quotaTotal ?? 1) : (used.get(r.id)?.quotaUsed ?? null),
    quotaTotal: used.get(r.id)?.quotaTotal ?? (used.get(r.id)?.full ? 1 : null),
    latencyMs: latency.get(r.id) ?? null,
    rootPath: r.root_path,
    ...(r.breaker === "open" && awaySince(r.provider, tripped.get(r.id) ?? null, now) !== null ? { away: true } : {}),
  }));
}

export async function poolsOf(env: Env, ctx: TenantContext): Promise<Map<string, Pool>> {
  const scope = controlScope(env, ctx);
  const [pools, members] = await Promise.all([
    scope.select<{ id: string; strategy: Strategy }>("storage_pool", {}, { columns: ["id", "strategy"] }),
    scope.select<{ pool_id: string; connection_id: string }>("storage_pool_member", {}, { columns: ["pool_id", "connection_id"], orderBy: [["connection_id", "asc"]] }),
  ]);
  return new Map(pools.map((p) => [p.id, { id: p.id, strategy: p.strategy, members: members.filter((m) => m.pool_id === p.id).map((m) => m.connection_id) }]));
}

/**
 * Where whole copies of a new photo go. One that is kept as shards alone is cut
 * afterwards (shards.ts). Until then it is as safe as any other: two whole
 * copies, on connections that will have shards of it.
 */
export const wholeGroups = (by: ReturnType<typeof groupsFor>, pools: ReadonlyMap<string, Pool>): CopyGroup[] =>
  by.erasure && by.groups.length === 0 ? [{ from: pools.get(by.erasure.pool)?.members ?? [], count: WHOLE_COPIES, pool: by.erasure.pool }] : by.groups;

export async function layoutOf(env: Env, ctx: TenantContext): Promise<Layout> {
  const scope = controlScope(env, ctx);
  const [conns, pools, policies, setting, libraries, own] = await Promise.all([
    liveConnections(env, ctx),
    poolsOf(env, ctx),
    scope.select<{ id: string; rules: string }>("storage_policy", {}, { columns: ["id", "rules"] }),
    scope.first<{ default_policy_id: string | null }>("storage_setting"),
    scope.select<{ id: string; policy_id: string }>("photos_library", { policy_id: { not: null } }, { columns: ["id", "policy_id"] }),
    scope.select<{ connection_id: string; object_lock: number }>("storage_connection_lock", {}, { columns: ["connection_id", "object_lock"] }),
  ]);
  const byId = new Map(policies.map((p) => [p.id, JSON.parse(p.rules) as PolicyRules]));
  const named = new Map(libraries.map((l) => [l.id, l.policy_id]));
  const defaultPolicyId = setting?.default_policy_id ?? null;
  return { conns, pools, policies: byId, defaultPolicyId, lockable: new Map(own.map((r) => [r.connection_id, r.object_lock === 1])), policyOf: (libraryId) => byId.get(named.get(libraryId) ?? "") ?? byId.get(defaultPolicyId ?? "") ?? null };
}
