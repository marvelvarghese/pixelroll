import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

/**
 * Notes every copy of a photo's original for deletion, as the copies are when
 * the batch runs: one that was moved to another connection a moment ago is
 * noted where it is now. Put it before the statement that deletes their rows,
 * whose ids it takes over.
 */
export function noteOriginalsStatement(env: ShardEnv, ctx: TenantContext, assetId: string, now: number): D1PreparedStatement {
  return indexDb(env, ctx.shardId)
    .prepare(
      `INSERT INTO photos_file_delete (tenant_id, id, connection_id, path, size_bytes, created_at)
       SELECT tenant_id, 'fdl_' || substr(id, 5), connection_id, path, size_bytes, ?3 FROM photos_replica WHERE tenant_id = ?1 AND asset_id = ?2`,
    )
    .bind(ctx.tenantId, assetId, now);
}

/** The same for whole photos: their originals, and what was made from them. */
export function noteFilesStatement(env: ShardEnv, ctx: TenantContext, assetIds: string[], now: number): D1PreparedStatement {
  return indexDb(env, ctx.shardId)
    .prepare(
      `INSERT INTO photos_file_delete (tenant_id, id, connection_id, path, size_bytes, created_at)
       SELECT tenant_id, 'fdl_' || substr(id, 5), connection_id, path, size_bytes, ?3 FROM photos_replica
       WHERE tenant_id = ?1 AND (asset_id IN (SELECT value FROM json_each(?2))
         OR derivative_id IN (SELECT id FROM photos_derivative WHERE tenant_id = ?1 AND asset_id IN (SELECT value FROM json_each(?2))))`,
    )
    .bind(ctx.tenantId, JSON.stringify(assetIds), now);
}
