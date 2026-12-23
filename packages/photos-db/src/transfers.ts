import { controlDb, type ShardEnv } from "./resolve.js";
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
}

/** The next transfer that may start, most urgent and then oldest first; and when the first one that waits may. */
export async function nextTransfer(env: ShardEnv, ctx: TenantContext, now: number): Promise<{ transfer: QueuedTransfer | null; dueAt: number | null }> {
  const db = controlDb(env);
  const queued = "FROM storage_transfer t JOIN storage_transfer_file f ON f.transfer_id = t.id AND f.tenant_id = t.tenant_id LEFT JOIN storage_transfer_copy c ON c.transfer_id = t.id AND c.tenant_id = t.tenant_id WHERE t.tenant_id = ?1 AND t.state = 'queued'";
  const transfer = await db
    .prepare(
      `SELECT t.id, t.kind, t.priority, t.attempts, t.from_connection_id, t.to_connection_id,
              f.source_ref, f.source_name, f.target_name, f.size_bytes, f.began, f.target_ref,
              c.asset_id, c.derivative_id, c.replaces, c.checksum_sha1
       ${queued} AND f.not_before <= ?2 ORDER BY t.priority, t.created_at, t.id LIMIT 1`,
    )
    .bind(ctx.tenantId, now)
    .first<QueuedTransfer>();
  if (transfer) return { transfer, dueAt: now };
  const due = await db.prepare(`SELECT min(f.not_before) AS at ${queued}`).bind(ctx.tenantId).first<{ at: number | null }>();
  return { transfer: null, dueAt: due?.at ?? null };
}
