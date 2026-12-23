import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// What the general scope cannot ask about imports (PXM-1): counting items by
// what became of them. As everywhere, each statement carries the tenant.

export async function importCounts(env: ShardEnv, ctx: TenantContext, importId: string): Promise<Record<string, number>> {
  const rows = await indexDb(env, ctx.shardId).prepare("SELECT state, count(*) AS n FROM photos_import_item WHERE tenant_id = ? AND import_id = ? GROUP BY state").bind(ctx.tenantId, importId).all<{ state: string; n: number }>();
  return Object.fromEntries(rows.results.map((r) => [r.state, r.n]));
}
