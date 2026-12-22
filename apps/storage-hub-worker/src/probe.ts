import type { ConnectionProbe, ConnectionProbeReport, ProbeKind } from "@saas/contracts/photos";
import { controlScope, newId, resolveTenant, type TenantContext } from "@saas/photos-db";
import { AdapterError, type StorageAdapter } from "@saas/storage-adapters";
import { CHECK_KEY, toWire, type ConnectionRow } from "./connections.js";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { outcomeOf } from "./governed.js";
import { errorResponse, successResponse } from "./http.js";
import { connectionAdapter, governorOf, recordBreaker } from "./objects.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./store.js";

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

/** Runs the checks and records them; the connection's stored quota is refreshed. */
export async function probeConnection(env: Env, ctx: TenantContext, row: ConnectionRow, requestId: string): Promise<ConnectionProbeReport> {
  const scope = controlScope(env, ctx);
  const results: Omit<ConnectionProbe, "id" | "at">[] = [];
  let adapter: StorageAdapter | null = null;
  let checksumKind = "";
  const quota: ConnectionProbeReport["quota"] = { usedBytes: null, totalBytes: null, source: "none" };

  let refusal: unknown = null;
  results.push(
    await timed("auth", async () => {
      adapter = (await connectionAdapter(env, ctx, row.id, requestId, { ungoverned: true })).adapter;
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
  if (governor) {
    const ok = results.every((r) => r.ok);
    const change = ok ? await governor.reset().catch(() => null) : outcomeOf(refusal).outcome === "auth" && refusal ? await governor.report(null, "auth").catch(() => null) : null;
    if (change && change.breaker !== row.breaker) await recordBreaker(env, ctx, row.id, change.breaker);
  }

  const at = Date.now();
  const probes: ConnectionProbe[] = results.map((r) => ({ id: newId("prb", at), ...r, at: new Date(at).toISOString() }));
  const statements = probes.map((p) =>
    scope.insertStatement("storage_connection_probe", { id: p.id, connection_id: row.id, kind: p.kind, ok: p.ok ? 1 : 0, latency_ms: p.latencyMs, error: p.error, at }),
  );
  if (results.some((r) => r.kind === "quota" && r.ok)) {
    statements.push(scope.updateStatement("storage_connection", { id: row.id }, { quota_used: quota.usedBytes, quota_total: quota.totalBytes, quota_read_at: at, updated_at: at }));
  }
  await scope.atomically(statements);
  const fresh = (await scope.first<ConnectionRow>("storage_connection", { id: row.id })) ?? row;
  return { connection: toWire(fresh), ok: probes.every((p) => p.ok), checksumKind: checksumKind || "unknown", quota, probes };
}

export async function handleProbe(env: Env, org: string, connectionId: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
  const row = await controlScope(env, ctx).first<ConnectionRow>("storage_connection", { id: connectionId, state: { not: "removed" } });
  if (!row) return errorResponse("not_found", "No such connection", 404, requestId);
  return successResponse(await probeConnection(env, ctx, row, requestId), requestId);
}
