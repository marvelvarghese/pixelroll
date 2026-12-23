import { indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

/**
 * Notes the files that were made from these photos for deletion, as they are
 * when the batch runs: a copy that lands at that moment is noted too. Put it
 * before the statements that delete their rows, whose ids it takes over. The
 * photos' own files go by way of the trash (`trashOriginals`), or, with
 * `originals`, like the rest.
 */
export function noteMadeStatement(env: ShardEnv, ctx: TenantContext, assetIds: string[], now: number, opts: { originals: boolean } = { originals: false }): D1PreparedStatement {
  return indexDb(env, ctx.shardId)
    .prepare(
      `INSERT INTO photos_file_delete (tenant_id, id, connection_id, path, size_bytes, created_at)
       SELECT tenant_id, 'fdl_' || substr(id, 5), connection_id, path, size_bytes, ?3 FROM photos_replica
       WHERE tenant_id = ?1 AND (derivative_id IN (SELECT id FROM photos_derivative WHERE tenant_id = ?1 AND asset_id IN (SELECT value FROM json_each(?2)))
         ${opts.originals ? "OR asset_id IN (SELECT value FROM json_each(?2))" : ""})`,
    )
    .bind(ctx.tenantId, JSON.stringify(assetIds), now);
}
