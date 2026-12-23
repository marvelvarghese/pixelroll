import { controlScope, type TenantContext } from "@saas/photos-db";
import type { PlacementConnection, PolicyRules, Pool, Strategy } from "@saas/placement";
import type { Env } from "./env.js";
import type { ConnectionUsage } from "./ledger.js";
import { ledgerFor } from "./pool-ledger.js";

// The world as placement sees it (packages/placement): a tenant's connections
// with what is used on them, its pools, and which policy each library follows.

export * from "@saas/placement";

/** Until a connection could be in several pools there was one ledger per tenant, and that is what keeps a byte from being given out twice. */
export const DEFAULT_POOL = "default";

interface ConnRow {
  id: string;
  role: PlacementConnection["role"];
  state: PlacementConnection["state"];
  mode: PlacementConnection["mode"];
  breaker: PlacementConnection["breaker"];
  priority: number;
  cap_bytes: number | null;
  quota_used: number | null;
  quota_total: number | null;
  failure_domain: string;
  root_path: string;
}

export interface Layout {
  conns: PlacementConnection[];
  pools: ReadonlyMap<string, Pool>;
  /** By id. */
  policies: ReadonlyMap<string, PolicyRules>;
  defaultPolicyId: string | null;
  /** The policy a library follows; null: by role. */
  policyOf(libraryId: string): PolicyRules | null;
}

/** Bytes used and reserved on each connection, as the ledger knows them; none where it cannot be asked. */
async function usages(env: Env, ctx: TenantContext): Promise<Map<string, ConnectionUsage>> {
  if (!env.POOL_LEDGER) return new Map();
  const all = await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<ConnectionUsage[]>({ op: "all" }).catch(() => []);
  return new Map((Array.isArray(all) ? all : []).map((u) => [u.connectionId, u]));
}

export async function liveConnections(env: Env, ctx: TenantContext): Promise<PlacementConnection[]> {
  const scope = controlScope(env, ctx);
  const [rows, health, used] = await Promise.all([
    scope.select<ConnRow>("storage_connection", { state: { not: "removed" } }),
    scope.select<{ connection_id: string; latency_ms: number | null }>("storage_connection_health", {}, { columns: ["connection_id", "latency_ms"] }),
    usages(env, ctx),
  ]);
  const latency = new Map(health.map((h) => [h.connection_id, h.latency_ms]));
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
    quotaUsed: r.quota_used,
    quotaTotal: r.quota_total,
    latencyMs: latency.get(r.id) ?? null,
    rootPath: r.root_path,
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

export async function layoutOf(env: Env, ctx: TenantContext): Promise<Layout> {
  const scope = controlScope(env, ctx);
  const [conns, pools, policies, setting, libraries] = await Promise.all([
    liveConnections(env, ctx),
    poolsOf(env, ctx),
    scope.select<{ id: string; rules: string }>("storage_policy", {}, { columns: ["id", "rules"] }),
    scope.first<{ default_policy_id: string | null }>("storage_setting"),
    scope.select<{ id: string; policy_id: string }>("photos_library", { policy_id: { not: null } }, { columns: ["id", "policy_id"] }),
  ]);
  const byId = new Map(policies.map((p) => [p.id, JSON.parse(p.rules) as PolicyRules]));
  const named = new Map(libraries.map((l) => [l.id, l.policy_id]));
  const defaultPolicyId = setting?.default_policy_id ?? null;
  return { conns, pools, policies: byId, defaultPolicyId, policyOf: (libraryId) => byId.get(named.get(libraryId) ?? "") ?? byId.get(defaultPolicyId ?? "") ?? null };
}
