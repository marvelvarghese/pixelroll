import { contextForTenant } from "@saas/photos-db";
import { connectionAdapter } from "./objects.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL, groupsFor, layoutOf, place } from "./placement.js";
import { readFacts } from "./facts.js";

// Storing an asset's original copies (design §1.3, PX-16): placement by its
// library's policy, or by role, capacity reserved in the PoolLedger, the copies written in
// parallel, reservations committed for copies that landed and released for
// the rest. Internal: photos-worker calls it during an upload.
//
//   POST /v1/internal/tenants/{ten}/assets/{ast}:store?key=…&facts=…   body: bytes
//        facts: {libraryId, kind, mime, ownerId, takenAt, favourite}, for the policy's rules

export const STORE_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26}):store$/;
const KEY_RE = /^[A-Za-z0-9._\-/]{1,512}$/;

export interface StoredCopy {
  connectionId: string;
  path: string;
  providerChecksum: string | null;
  checksumKind: string;
  sizeBytes: number;
}

export async function handleStore(request: Request, env: Env, tenantId: string, assetId: string, requestId: string): Promise<Response> {
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const q = new URL(request.url).searchParams;
  const key = q.get("key") ?? "";
  if (!KEY_RE.test(key) || key.includes("..")) return errorResponse("validation_failed", "Invalid key", 400, requestId);
  const body = new Uint8Array(await request.arrayBuffer());
  const contentType = request.headers.get("content-type") ?? "application/octet-stream";

  const layout = await layoutOf(env, ctx);
  const { conns } = layout;
  if (conns.length === 0) return errorResponse("no_connections", "Add a storage connection before uploading", 409, requestId);
  const about = readFacts(q.get("facts"), body.byteLength);
  const by = about && groupsFor(layout.policyOf(about.libraryId), about.facts, layout.pools, conns, Date.now());
  const plan = by ? place(assetId, body.byteLength, conns, by.groups, by.spread) : place(assetId, body.byteLength, conns);
  if (plan.targets.length === 0) return errorResponse("under_replicated", "No connection can take this file", 409, requestId);

  const ledger = env.POOL_LEDGER ? ledgerFor(env.POOL_LEDGER, tenantId, DEFAULT_POOL) : null;
  const results = await Promise.all(
    plan.targets.map(async (connectionId) => {
      let reservation: { id: string } | null = null;
      try {
        if (ledger) reservation = await ledger.call<{ id: string }>({ op: "reserve", connectionId, bytes: Math.max(1, body.byteLength) });
        const { adapter } = await connectionAdapter(env, ctx, connectionId, requestId);
        const stored = await adapter.put(key, body, contentType);
        if (ledger && reservation) await ledger.call({ op: "commit", reservationId: reservation.id, actualBytes: body.byteLength });
        return { ok: true as const, copy: { connectionId, path: stored.path, providerChecksum: stored.providerChecksum, checksumKind: stored.checksumKind, sizeBytes: stored.sizeBytes } };
      } catch (err) {
        if (ledger && reservation) await ledger.call({ op: "release", reservationId: reservation.id }).catch(() => undefined);
        return { ok: false as const, connectionId, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  const copies = results.flatMap((r) => (r.ok ? [r.copy] : []));
  const failed = results.flatMap((r) => (r.ok ? [] : [{ connectionId: r.connectionId, error: r.error }]));
  return successResponse({ wanted: plan.wanted, copies, failed, spilled: plan.spilled }, requestId, copies.length ? 201 : 502);
}
