import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

/**
 * Photos whose pipeline finished, but as it was before: never by the one that
 * keeps `photos_asset_media`; a RAW before its size was read rightly
 * (`fixedAt`); or before photos had a folder, a town and their own tags, which
 * the folder tells, since every photo has one. A photo that is run again is no longer among them, whether that
 * works or fails.
 */
export async function outdatedAssets(env: ShardEnv, ctx: TenantContext, fixedAt: number, limit: number): Promise<{ id: string; library_id: string }[]> {
  const res = await indexDb(env, ctx.shardId)
    .prepare(
      `SELECT a.id, a.library_id FROM photos_asset a LEFT JOIN photos_asset_media m ON m.asset_id = a.id
       WHERE a.tenant_id = ? AND a.pipeline_state = 'done' AND (m.processed_at IS NULL OR (a.kind = 'raw' AND m.processed_at < ?)
         OR NOT EXISTS (SELECT 1 FROM photos_asset_folder d WHERE d.asset_id = a.id)) ORDER BY a.id LIMIT ?`,
    )
    .bind(ctx.tenantId, fixedAt, limit)
    .all<{ id: string; library_id: string }>();
  return res.results;
}
