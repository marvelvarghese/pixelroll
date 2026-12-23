import { controlDb, indexDb, type ShardEnv } from "./resolve.js";
import type { TenantContext } from "./scope.js";

// The transfer queue's one question that needs a join (PXH-12). Everything else
// about transfers goes through the control scope.

export type TransferKind = "copy" | "move" | "repair" | "rebalance" | "drain";

export interface QueuedTransfer {
  id: string;
  kind: TransferKind;
  priority: number;
  attempts: number;
  from_connection_id: string;
  to_connection_id: string;
  source_ref: string;
  source_name: string;
  target_name: string;
  size_bytes: number;
  began: number;
  target_ref: string | null;
  /** The photo this makes a copy of, when it is one PixelRoll asked for; null for a person's own copy or move. */
  asset_id: string | null;
  derivative_id: string | null;
  replaces: string | null;
  checksum_sha1: string | null;
  /** How the photo is cut, when this makes one of its shards, or a copy from them. */
  k: number | null;
  m: number | null;
  /** Which shard; null: the whole file. */
  shard_index: number | null;
}

/** The next transfer that may start, most urgent and then oldest first; and when the first one that waits may. */
export async function nextTransfer(env: ShardEnv, ctx: TenantContext, now: number): Promise<{ transfer: QueuedTransfer | null; dueAt: number | null }> {
  const db = controlDb(env);
  const queued = "FROM storage_transfer t JOIN storage_transfer_file f ON f.transfer_id = t.id AND f.tenant_id = t.tenant_id LEFT JOIN storage_transfer_copy c ON c.transfer_id = t.id AND c.tenant_id = t.tenant_id LEFT JOIN storage_transfer_shard h ON h.transfer_id = t.id AND h.tenant_id = t.tenant_id WHERE t.tenant_id = ?1 AND t.state = 'queued'";
  const transfer = await db
    .prepare(
      `SELECT t.id, t.kind, t.priority, t.attempts, t.from_connection_id, t.to_connection_id,
              f.source_ref, f.source_name, f.target_name, f.size_bytes, f.began, f.target_ref,
              c.asset_id, c.derivative_id, c.replaces, c.checksum_sha1, h.k, h.m, h.shard_index
       ${queued} AND f.not_before <= ?2 ORDER BY t.priority, t.created_at, t.id LIMIT 1`,
    )
    .bind(ctx.tenantId, now)
    .first<QueuedTransfer>();
  if (transfer) return { transfer, dueAt: now };
  const due = await db.prepare(`SELECT min(f.not_before) AS at ${queued}`).bind(ctx.tenantId).first<{ at: number | null }>();
  return { transfer: null, dueAt: due?.at ?? null };
}

/** Bytes on each connection by the photos' own rows and what is in its trash: what the capacity ledger should say. A copy that is missing takes none, and neither does a file that was there before PixelRoll. */
export async function bytesByConnection(env: ShardEnv, ctx: TenantContext): Promise<Map<string, number>> {
  const rows = await indexDb(env, ctx.shardId)
    .prepare("SELECT connection_id, sum(n) AS n FROM (SELECT connection_id, sum(size_bytes) AS n FROM photos_replica r WHERE tenant_id = ?1 AND state <> 'missing' AND NOT EXISTS (SELECT 1 FROM photos_adopted_file f WHERE f.tenant_id = r.tenant_id AND f.connection_id = r.connection_id AND f.path = r.path) GROUP BY connection_id UNION ALL SELECT connection_id, sum(size_bytes) AS n FROM photos_shard WHERE tenant_id = ?1 AND state <> 'missing' GROUP BY connection_id UNION ALL SELECT connection_id, sum(size_bytes) AS n FROM photos_trash_file WHERE tenant_id = ?1 GROUP BY connection_id) GROUP BY connection_id")
    .bind(ctx.tenantId)
    .all<{ connection_id: string; n: number }>();
  return new Map(rows.results.map((r) => [r.connection_id, r.n]));
}

/** How many photos are in the repair queue, by why. */
export async function repairCounts(env: ShardEnv, ctx: TenantContext): Promise<Record<string, number>> {
  const rows = await indexDb(env, ctx.shardId).prepare("SELECT reason, count(*) AS n FROM photos_repair WHERE tenant_id = ? GROUP BY reason").bind(ctx.tenantId).all<{ reason: string; n: number }>();
  return Object.fromEntries(rows.results.map((r) => [r.reason, r.n]));
}

/** Why photos with a copy on this connection are waiting in the repair queue, and how many. */
export async function repairCountsOn(env: ShardEnv, ctx: TenantContext, connectionId: string): Promise<Record<string, number>> {
  const rows = await indexDb(env, ctx.shardId)
    .prepare("SELECT q.reason, count(DISTINCT q.asset_id) AS n FROM (SELECT tenant_id, connection_id, asset_id, state FROM photos_replica UNION ALL SELECT tenant_id, connection_id, asset_id, state FROM photos_shard) r JOIN photos_repair q ON q.asset_id = r.asset_id AND q.tenant_id = r.tenant_id WHERE r.tenant_id = ? AND r.connection_id = ? AND r.state IN ('ok', 'suspect', 'missing') GROUP BY q.reason")
    .bind(ctx.tenantId, connectionId)
    .all<{ reason: string; n: number }>();
  return Object.fromEntries(rows.results.map((r) => [r.reason, r.n]));
}
