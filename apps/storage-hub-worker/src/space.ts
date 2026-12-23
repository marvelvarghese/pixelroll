import { controlScope, type TenantContext } from "@saas/photos-db";
import { AdapterError } from "@saas/storage-adapters";
import { audit } from "./alerts.js";
import type { Env } from "./env.js";
import { LedgerError, type ConnectionUsage } from "./ledger.js";
import { DEFAULT_POOL } from "./placement.js";
import { beginRebalance } from "./rebalance.js";
import { ledgerFor } from "./pool-ledger.js";

// Room on a connection, for whoever writes to one (PXP-4): bytes are reserved
// before a file is sent, counted when it has landed, and given back when it has
// not. Every write goes through `withRoom`, so no two can use the same bytes.

/**
 * Counts a file's bytes on a connection while `write` puts it there. Fails with
 * `quota_exceeded`, before anything is sent, when there is no room. `counted`
 * says whether what was found is new; `other`, that it is not a photo's copy.
 */
export async function withRoom<T extends { sizeBytes: number }>(env: Env, ctx: TenantContext, connectionId: string, bytes: number, write: () => Promise<T>, opts: { counted?: (written: T) => boolean; other?: boolean } = {}): Promise<T> {
  if (!env.POOL_LEDGER) return write();
  const ledger = ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL);
  const { id } = await ledger.call<{ id: string }>({ op: "reserve", connectionId, bytes: Math.max(1, bytes) });
  let written: T;
  try {
    written = await write();
  } catch (err) {
    await ledger.call({ op: "release", reservationId: id }).catch(() => undefined);
    // Fuller than its last reading says: believed, until there is a new one.
    if (err instanceof AdapterError && err.code === "quota") await ledger.call({ op: "full", connectionId }).catch(() => undefined);
    throw err;
  }
  // The file is there, so nothing from here on may say it is not.
  if (opts.counted && !opts.counted(written)) await ledger.call({ op: "release", reservationId: id }).catch(() => undefined);
  else await landed(env, ctx, { reservationId: id, connectionId, bytes: written.sizeBytes || bytes, other: opts.other === true });
  return written;
}

/** A file is there to stay: its bytes go from reserved to used. With a `connectionId` they count even when the reservation is no more. */
export async function landed(env: Env, ctx: TenantContext, f: { reservationId: string; connectionId?: string; bytes: number; other: boolean }): Promise<void> {
  if (!env.POOL_LEDGER) return;
  const u = await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<ConnectionUsage>({ op: "commit", reservationId: f.reservationId, actualBytes: f.bytes, ...(f.connectionId ? { connectionId: f.connectionId } : {}), other: f.other }).catch(() => null);
  if (u?.crossed) await highWater(env, ctx, u);
}

export async function giveBack(env: Env, ctx: TenantContext, connectionId: string, bytes: number): Promise<void> {
  if (env.POOL_LEDGER && bytes > 0) await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call({ op: "free", connectionId, bytes }).catch(() => undefined);
}

/** A connection went over 90% full. Said once, until it is below 85% again; and copies start to move off it, if they have somewhere to go. */
export async function highWater(env: Env, ctx: TenantContext, u: ConnectionUsage): Promise<void> {
  const row = await controlScope(env, ctx).first<{ id: string; label: string; provider: string }>("storage_connection", { id: u.connectionId }).catch(() => null);
  if (!row) return;
  await audit(env, ctx, "storage.pool.high_water", row, `Storage connection "${row.label}" is over 90% full`, {
    payload: { usedBytes: u.usedBytes, capBytes: u.capBytes, quotaUsed: u.quotaUsed, quotaTotal: u.quotaTotal },
  });
  await beginRebalance(env, ctx, { connectionId: u.connectionId }).catch(() => undefined);
}

export const isFull = (err: unknown): boolean => (err instanceof LedgerError && err.code === "quota_exceeded") || (err instanceof AdapterError && err.code === "quota");
