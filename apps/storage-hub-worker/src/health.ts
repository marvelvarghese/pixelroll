import { controlScope, type TenantContext } from "@saas/photos-db";
import { askToReconnect, audit } from "./alerts.js";
import { awaySince } from "./away.js";
import type { Env } from "./env.js";
import { beginScrub } from "./scrub.js";
import { wakeKeeper } from "./keeper.js";
import type { Breaker, GovernorState, TripReason } from "./governor.js";

// A connection's health (storage-hub design §1, PXH-9): one number from 0 to 1
// for people and for placement, from what the governor and the checks saw.

export interface HealthInput {
  breaker: Breaker;
  /** Recent checks, newest first. */
  checks: boolean[];
  /** The governor's rate as a share of the manifest's hint. */
  pace: number | null;
  latencyMs: number | null;
  quotaUsed: number | null;
  quotaTotal: number | null;
}

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/**
 * 0 while the breaker is open. Otherwise the share of recent checks that
 * passed, newer ones counting more, lowered a little for a provider that keeps
 * asking us to slow down, that answers slowly, or that is nearly full.
 */
export function healthScore(h: HealthInput): number {
  if (h.breaker === "open") return 0;
  let weight = 0;
  let passed = 0;
  h.checks.slice(0, 20).forEach((ok, i) => {
    const w = 0.8 ** i;
    weight += w;
    if (ok) passed += w;
  });
  let score = weight ? passed / weight : 1;
  if (h.breaker === "half_open") score = Math.min(score, 0.3);
  if (h.pace !== null) score *= 0.7 + 0.3 * clamp(h.pace, 0, 1);
  // Up to a second costs nothing; ten seconds or more costs 30%.
  if (h.latencyMs !== null) score *= 1 - 0.3 * clamp((h.latencyMs - 1000) / 9000, 0, 1);
  if (h.quotaTotal && h.quotaUsed !== null && h.quotaUsed / h.quotaTotal > 0.95) score *= 0.8;
  return Math.round(score * 100) / 100;
}

interface Row {
  id: string;
  label: string;
  provider: string;
  breaker: Breaker;
  quota_used: number | null;
  quota_total: number | null;
}

/** Recomputes the score from what is stored and what the governor knows now. */
export async function refreshScore(env: Env, ctx: TenantContext, connectionId: string, governor: GovernorState | null): Promise<number> {
  const scope = controlScope(env, ctx);
  const row = await scope.first<Row>("storage_connection", { id: connectionId });
  if (!row) return 0;
  const probes = await scope.select<{ at: number; ok: number }>("storage_connection_probe", { connection_id: connectionId }, { columns: ["at", "ok"], orderBy: [["at", "desc"]], limit: 80 });
  // One check is several probes at one moment; it passed when all of them did.
  const checks = new Map<number, boolean>();
  for (const p of probes) checks.set(p.at, (checks.get(p.at) ?? true) && p.ok === 1);
  const health = await scope.first<{ latency_ms: number | null }>("storage_connection_health", { connection_id: connectionId });
  const score = healthScore({
    breaker: row.breaker,
    checks: [...checks.values()],
    pace: governor ? governor.rate / governor.hint.requestsPerSecond : null,
    latencyMs: governor?.latencyMs ?? health?.latency_ms ?? null,
    quotaUsed: row.quota_used,
    quotaTotal: row.quota_total,
  });
  await scope.update("storage_connection", { id: connectionId }, { health_score: score });
  return score;
}

/** Writes a connection's health row, making it on first use. */
export async function saveHealth(env: Env, ctx: TenantContext, connectionId: string, patch: Record<string, string | number | null>): Promise<void> {
  const scope = controlScope(env, ctx);
  const values = { ...patch, updated_at: Date.now() };
  if ((await scope.update("storage_connection_health", { connection_id: connectionId }, values)) > 0) return;
  // Two first writers: the second finds the row there.
  await scope.insert("storage_connection_health", { connection_id: connectionId, ...values }).catch(() => scope.update("storage_connection_health", { connection_id: connectionId }, values));
}

/**
 * The breaker opened or closed. The connection's row says so, for placement and
 * the console; the change is audited; and when access was lost, whoever
 * connected it is asked to reconnect. Many calls can notice one outage: only
 * the one that changes the row speaks.
 */
export async function breakerChanged(env: Env, ctx: TenantContext, connectionId: string, to: Breaker, reason: TripReason | null, now = Date.now()): Promise<void> {
  const scope = controlScope(env, ctx);
  const open = to === "open";
  const changed = await scope.update("storage_connection", { id: connectionId, breaker: open ? { not: "open" } : { not: "closed" } }, { breaker: open ? "open" : "closed", updated_at: now });
  if (changed === 0) return;
  const was = await scope.first<{ breaker_reason: TripReason | null; tripped_at: number | null }>("storage_connection_health", { connection_id: connectionId });
  await saveHealth(env, ctx, connectionId, { breaker_reason: open ? reason : null, tripped_at: open ? now : null });
  await refreshScore(env, ctx, connectionId, null);
  const row = await scope.first<Row>("storage_connection", { id: connectionId });
  if (!row) return;
  // Photos that waited for it need not wait for their turn.
  // After days away its copies are relied on again, for every photo.
  if (!open) await wakeKeeper(env, ctx.tenantId, { retry: "connections_unavailable", ...(awaySince(row.provider, was?.tripped_at ?? null, now) !== null ? { survey: "connection_back" } : {}) });
  // Nobody watched over its copies while it was shut to us, and it may be another account now.
  if (!open && was?.breaker_reason === "auth") await beginScrub(env, ctx, { connectionId, reason: "reconnected", read: false });
  if (!open) return audit(env, ctx, "storage.connection.restored", row, `Storage connection "${row.label}" works again`);
  await audit(env, ctx, "storage.connection.tripped", row, reason === "auth" ? `Storage connection "${row.label}" lost its access` : `Storage connection "${row.label}" stopped answering`, { payload: { reason } });
  if (reason !== "auth") return;
  const who = await scope.first<{ created_by: string | null; alert_email: string | null }>("storage_connection_health", { connection_id: connectionId });
  if (who?.alert_email) await askToReconnect(env, ctx, row, { email: who.alert_email, userId: who.created_by }, now);
}
