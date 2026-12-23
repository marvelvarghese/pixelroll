import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

/**
 * Photos whose pipeline finished, but as it was before: never by the one that
 * keeps `photos_asset_media`, or a RAW before its size was read rightly
 * (`fixedAt`). A photo that is run again is no longer among them, whether that
 * works or fails.
 */
export async function outdatedAssets(env: ShardEnv, ctx: TenantContext, fixedAt: number, limit: number): Promise<{ id: string; library_id: string }[]> {
  const res = await indexDb(env, ctx.shardId)
    .prepare(
      `SELECT a.id, a.library_id FROM photos_asset a LEFT JOIN photos_asset_media m ON m.asset_id = a.id
       WHERE a.tenant_id = ? AND a.pipeline_state = 'done' AND (m.processed_at IS NULL OR (a.kind = 'raw' AND m.processed_at < ?)) ORDER BY a.id LIMIT ?`,
    )
    .bind(ctx.tenantId, fixedAt, limit)
    .all<{ id: string; library_id: string }>();
  return res.results;
}
