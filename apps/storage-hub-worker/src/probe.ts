import type { ConnectionProbe, ConnectionProbeReport, ProbeKind } from "@saas/contracts/photos";
import { contextForTenant, controlScope, newId, resolveTenant, type TenantContext } from "@saas/photos-db";
import { AdapterError, type StorageAdapter } from "@saas/storage-adapters";
import { CHECK_KEY, healthOf, toWire, type ConnectionRow } from "./connections.js";
import { awaySince } from "./away.js";
import { CustodyError } from "./custody.js";
import type { Who } from "./connection-governor.js";
import type { Env } from "./env.js";
import { outcomeOf } from "./governed.js";
import { PRIORITY } from "./governor.js";
import { breakerChanged, refreshScore, saveHealth } from "./health.js";
import { indexer } from "./file-indexer.js";
import { wakeKeeper } from "./keeper.js";
import { errorResponse, successResponse } from "./http.js";
import { connectionAdapter, governorOf } from "./objects.js";
import type { ConnectionUsage } from "./ledger.js";
import { highWater } from "./space.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./placement.js";

// Probing a connection (storage-hub design §1, §2): does its credential still
// work, what is its quota, how fast does it answer, does it take a write. Each
// check is stored for the connection's health history.
//
//   POST /v1/organizations/{org}/storage/connections/{con}:probe

export const PROBE_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26}):probe$/;

/** Our wording for a failure: the code and what failed, nothing a provider wrote. */
export function probeError(err: unknown): string {
  if (err instanceof AdapterError || err instanceof CustodyError) return `${err.code}: ${err.message}`.slice(0, 300);
  return "unavailable: the provider could not be reached";
}

async function timed(kind: ProbeKind, work: () => Promise<void>, onError?: (err: unknown) => void): Promise<Omit<ConnectionProbe, "id" | "at">> {
  const started = Date.now();
  try {
    await work();
    return { kind, ok: true, latencyMs: Date.now() - started, error: null };
  } catch (err) {
    onError?.(err);
    return { kind, ok: false, latencyMs: Date.now() - started, error: probeError(err) };
  }
}

/** How long a connection's checks are kept. */
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Runs the checks and records them; the connection's quota, latency and score
 * are refreshed. One a person asked for goes past an open breaker, and closes
 * it when it passes. One on schedule takes its turn like any other call, so it
 * is the trial that an open breaker waits for.
 */
export async function probeConnection(env: Env, ctx: TenantContext, row: ConnectionRow, requestId: string, opts: { scheduled?: boolean } = {}): Promise<ConnectionProbeReport> {
  const scope = controlScope(env, ctx);
  const results: Omit<ConnectionProbe, "id" | "at">[] = [];
  let adapter: StorageAdapter | null = null;
  let checksumKind = "";
  const quota: ConnectionProbeReport["quota"] = { usedBytes: null, totalBytes: null, source: "none" };

  let refusal: unknown = null;
  results.push(
    await timed("auth", async () => {
      adapter = (await connectionAdapter(env, ctx, row.id, requestId, opts.scheduled ? { priority: PRIORITY.background } : { ungoverned: true })).adapter;
      checksumKind = adapter.capabilities.checksumKind;
      await adapter.list({ limit: 1 });
    }, (err) => (refusal = err)),
  );

  // Without a working credential the other checks would only repeat the failure.
  if (adapter && results[0]!.ok) {
    const a = adapter as StorageAdapter;
    results.push(
      await timed("quota", async () => {
        const q = await a.quota();
        // A server that cannot say leaves it to our ledger and the cap.
        if (q && q.usedBytes !== null) return void Object.assign(quota, q, { source: "provider" });
        const used = env.POOL_LEDGER ? (await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<{ usedBytes: number }>({ op: "usage", connectionId: row.id })).usedBytes : null;
        Object.assign(quota, { usedBytes: used, totalBytes: row.cap_bytes, source: row.cap_bytes === null ? "none" : "cap" });
      }),
      await timed("latency", async () => void (await a.list({ limit: 1 }))),
    );
    if (row.mode === "rw" || row.mode === "append") {
      results.push(
        await timed("write", async () => {
          const stored = await a.put(CHECK_KEY, new TextEncoder().encode(`pixelroll ${new Date().toISOString()}`), "text/plain");
          await a.delete(stored.path);
        }),
      );
    }
  }

  // The breaker learns from a check too: one that passes closes it, a lost credential opens it.
  const governor = governorOf(env, ctx, row);
  if (governor && !opts.scheduled) {
    const ok = results.every((r) => r.ok);
    const lost = refusal !== null && outcomeOf(refusal).outcome === "auth";
    const change = ok ? await governor.reset().catch(() => null) : lost ? await governor.report(null, "auth").catch(() => null) : null;
    if (change) await breakerChanged(env, ctx, row.id, change.breaker, change.breaker === "open" ? "auth" : null);
  }

  const at = Date.now();
  const probes: ConnectionProbe[] = results.map((r) => ({ id: newId("prb", at), ...r, at: new Date(at).toISOString() }));
  const statements = probes.map((p) =>
    scope.insertStatement("storage_connection_probe", { id: p.id, connection_id: row.id, kind: p.kind, ok: p.ok ? 1 : 0, latency_ms: p.latencyMs, error: p.error, at }),
  );
  if (results.some((r) => r.kind === "quota" && r.ok)) {
    // Only the provider's own figures: the others are the ledger's already.
    if (env.POOL_LEDGER && quota.source === "provider" && quota.usedBytes !== null) {
      const u = await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<ConnectionUsage>({ op: "quota", connectionId: row.id, used: quota.usedBytes, total: quota.totalBytes }).catch(() => null);
      if (u?.crossed) await highWater(env, ctx, u);
    }
    statements.push(scope.updateStatement("storage_connection", { id: row.id }, { quota_used: quota.usedBytes, quota_total: quota.totalBytes, quota_read_at: at, updated_at: at }));
  }
  statements.push(scope.deleteStatement("storage_connection_probe", { connection_id: row.id, at: { lt: at - KEEP_MS } }));
  await scope.atomically(statements);
  const latency = results.find((r) => r.kind === "latency" && r.ok)?.latencyMs;
  await saveHealth(env, ctx, row.id, { checked_at: at, ...(latency === undefined ? {} : { latency_ms: latency }) });
  await refreshScore(env, ctx, row.id, governor ? await governor.state().catch(() => null) : null);
  const fresh = (await scope.first<ConnectionRow>("storage_connection", { id: row.id })) ?? row;
  return { connection: toWire(fresh, await healthOf(env, ctx, row.id)), ok: probes.every((p) => p.ok), checksumKind: checksumKind || "unknown", quota, probes };
}

export async function handleProbe(env: Env, org: string, connectionId: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
  const row = await controlScope(env, ctx).first<ConnectionRow>("storage_connection", { id: connectionId, state: { not: "removed" } });
  if (!row) return errorResponse("not_found", "No such connection", 404, requestId);
  return successResponse(await probeConnection(env, ctx, row, requestId), requestId);
}

const healthRow = (env: Env, ctx: TenantContext, id: string) => controlScope(env, ctx).first<{ checked_at: number | null; tripped_at: number | null }>("storage_connection_health", { connection_id: id }, { columns: ["checked_at", "tripped_at"] });

/** The governor's alarm: checks its connection, and says whether to go on doing so. */
export async function scheduledCheck(env: Env, who: Who): Promise<boolean> {
  const ctx = await contextForTenant(env, who.tenantId, "alarm:connection-governor");
  const row = ctx ? await controlScope(env, ctx).first<ConnectionRow>("storage_connection", { id: who.connectionId }) : null;
  if (!ctx || !row || row.state === "removed") return false;
  // Connections made before there was a file index get one here.
  await indexer(env, ctx, row.id, { op: "ensure" });
  // A paused connection is left alone; it is checked again once it is resumed.
  if (row.state !== "paused") {
    const before = await healthRow(env, ctx, row.id);
    await probeConnection(env, ctx, row, `check_${who.connectionId}`, { scheduled: true });
    const after = await healthRow(env, ctx, row.id);
    // This check is the first to find that it has been away for too long.
    const since = awaySince(row.provider, after?.tripped_at ?? null, Date.now());
    if (since !== null && (before?.checked_at ?? 0) < since) await wakeKeeper(env, ctx.tenantId, { survey: "connection_away" });
  }
  return true;
}

export const PROBES_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})\/probes$/;

/** GET …/connections/{con}/probes: its health history, newest first. */
export async function handleProbes(env: Env, org: string, connectionId: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
  const scope = controlScope(env, ctx);
  if (!(await scope.first("storage_connection", { id: connectionId, state: { not: "removed" } }))) return errorResponse("not_found", "No such connection", 404, requestId);
  const rows = await scope.select<{ id: string; kind: ProbeKind; ok: number; latency_ms: number; error: string | null; at: number }>("storage_connection_probe", { connection_id: connectionId }, { orderBy: [["at", "desc"], ["id", "asc"]], limit: 200 });
  const data: ConnectionProbe[] = rows.map((r) => ({ id: r.id, kind: r.kind, ok: r.ok === 1, latencyMs: r.latency_ms, error: r.error, at: new Date(r.at).toISOString() }));
  return successResponse(data, requestId);
}
