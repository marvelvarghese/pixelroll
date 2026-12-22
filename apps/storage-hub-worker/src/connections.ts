import { controlScope, indexScope, newId, resolveTenant, type TenantContext } from "@saas/photos-db";
import type { StorageConnection } from "@saas/contracts/photos";
import { createDriveFolder, s3PresetForEndpoint } from "@saas/storage-adapters";
import { adapterFrom, CustodyError, mintCredential, revokeCredential, storeCredential } from "./custody.js";
import { audit } from "./alerts.js";
import type { Env } from "./env.js";
import { saveHealth } from "./health.js";
import { errorResponse, successResponse } from "./http.js";
import { manifest, MANIFESTS } from "./manifests.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./store.js";

// Storage connections (design §2.2, §3; PX-16): list, add (S3 keys, or a
// Google Drive grant from the OAuth callback), change, remove. Adding one
// proves it works: a small file is written and deleted before the row exists.

export const CONNECTIONS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections$/;
export const CONNECTION_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})$/;
/** Who runs a provider, for spreading copies: one outage or one lost account takes all of it. */
const COMPANY: Record<string, string> = { "google-drive": "google", onedrive: "microsoft" };
const ROLES = ["primary", "backup", "spare"] as const;
export const CHECK_KEY = ".pixelroll/connection-check";

export interface ConnectionRow {
  id: string;
  provider: string;
  integration_ref: string;
  label: string;
  root_path: string;
  mode: StorageConnection["mode"];
  role: StorageConnection["role"];
  cap_bytes: number | null;
  priority: number;
  failure_domain: string;
  tier: StorageConnection["tier"];
  health_score: number;
  breaker: StorageConnection["breaker"];
  quota_used: number | null;
  quota_total: number | null;
  state: StorageConnection["state"];
  created_at: number;
}

export interface HealthRow {
  connection_id: string;
  created_by: string | null;
  breaker_reason: "auth" | "unavailable" | null;
  latency_ms: number | null;
  checked_at: number | null;
}

export function healthOf(env: Env, ctx: TenantContext, connectionId: string): Promise<HealthRow | null> {
  return controlScope(env, ctx).first<HealthRow>("storage_connection_health", { connection_id: connectionId });
}

export function toWire(r: ConnectionRow, h: HealthRow | null = null): StorageConnection {
  const domain = JSON.parse(r.failure_domain || "{}") as { account?: string; access?: string };
  const oauth = manifest(r.provider)?.connect === "oauth";
  return {
    id: r.id,
    provider: r.provider,
    label: r.label,
    // Without a name for the account the domain holds a credential ref, which is nobody's to see.
    account: domain.account && !domain.account.startsWith("isc_") ? domain.account : null,
    access: oauth ? (domain.access ?? "app") : null,
    rootPath: r.provider === "google-drive" ? "" : r.root_path,
    mode: r.mode,
    role: r.role,
    capBytes: r.cap_bytes,
    priority: r.priority,
    tier: r.tier,
    healthScore: r.health_score,
    breaker: r.breaker,
    breakerReason: r.breaker === "closed" ? null : (h?.breaker_reason ?? null),
    latencyMs: h?.latency_ms ?? null,
    checkedAt: h?.checked_at ? new Date(h.checked_at).toISOString() : null,
    quotaUsed: r.quota_used,
    quotaTotal: r.quota_total,
    state: r.state,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** The signed-in person, as api-edge authenticated them. */
export interface Actor {
  id: string;
  type: string;
  email: string | null;
}

async function tenant(env: Env, org: string, actorId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  return ctx ?? errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
}

function fail(err: unknown, requestId: string): Response {
  if (err instanceof CustodyError) return errorResponse(err.code, err.message, err.status, requestId);
  return errorResponse("connection_check_failed", `The connection did not accept a test file: ${err instanceof Error ? err.message : String(err)}`, 422, requestId);
}

export async function handleConnections(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const actorId = actor.id;
  const ctx = await tenant(env, org, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(env, ctx);
  if (request.method === "GET") {
    const rows = await scope.select<ConnectionRow>("storage_connection", { state: { not: "removed" } }, { orderBy: [["created_at", "asc"]] });
    const health = new Map((await scope.select<HealthRow>("storage_connection_health")).map((h) => [h.connection_id, h]));
    return successResponse(rows.map((r) => toWire(r, health.get(r.id) ?? null)), requestId);
  }
  if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);

  const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const m = manifest(String(b.provider ?? ""));
  if (!m) return errorResponse("validation_failed", `provider is ${MANIFESTS.map((x) => x.id).join(" or ")}`, 400, requestId);
  const existing = await scope.count("storage_connection", { state: { not: "removed" } });
  const role = ROLES.includes(b.role as (typeof ROLES)[number]) ? (b.role as ConnectionRow["role"]) : existing === 0 ? "primary" : "backup";
  if (existing === 0 && role !== "primary") return errorResponse("policy_invalid", "The first connection is the library's primary", 400, requestId);
  const label = typeof b.label === "string" && b.label.trim() ? b.label.trim().slice(0, 80) : m.displayName;
  const capBytes = Number.isInteger(b.capBytes) && (b.capBytes as number) > 0 ? (b.capBytes as number) : null;
  const priority = Number.isInteger(b.priority) && (b.priority as number) >= 1 && (b.priority as number) <= 9 ? (b.priority as number) : 5;

  // A credential serves one connection. Checked before anything can fail, because
  // a failed connect revokes its credential, and must never revoke another's.
  if (typeof b.integrationRef === "string" && (await scope.count("storage_connection", { integration_ref: b.integrationRef, state: { not: "removed" } })) > 0) {
    return errorResponse("credential_in_use", "That sign-in is already a connection", 409, requestId);
  }

  let ref: string | undefined;
  let rootPath = "";
  let failureDomain: Record<string, string>;
  try {
    if (m.connect === "keys") {
      const stored = await storeCredential(env.INTEGRATIONS_WORKER, m.id, org, actorId, (b.credentials ?? {}) as Record<string, unknown>, requestId);
      ref = stored.ref;
      rootPath = typeof b.rootPath === "string" ? b.rootPath.replace(/^\/+|\/+$/g, "").slice(0, 200) : "pixelroll";
      const host = new URL(String(stored.facts.endpoint ?? stored.facts.url)).host;
      if (m.id === "s3-compatible") {
        // Two regions of one service are one provider in different places, so a
        // known service is named by its preset, not by its host.
        const service = s3PresetForEndpoint(String(stored.facts.endpoint))?.id;
        failureDomain = { provider: `s3:${service ?? host}`, account: `${host}/${String(stored.facts.bucket)}`, location: host };
      } else failureDomain = { provider: `${m.id}:${host}`, account: `${String(stored.facts.username)}@${host}`, location: host };
    } else {
      if (typeof b.integrationRef !== "string") return errorResponse("validation_failed", `integrationRef from the ${m.displayName} sign-in is required`, 400, requestId);
      ref = b.integrationRef;
      const minted = await mintCredential(env.INTEGRATIONS_WORKER, org, ref, requestId);
      if (minted.kind !== "oauth" || minted.provider !== m.id) return errorResponse("validation_failed", `Not a ${m.displayName} credential`, 400, requestId);
      // Drive addresses its folder by id. Dropbox's App folder app and OneDrive
      // are in their own folder already.
      if (m.id === "google-drive") rootPath = await createDriveFolder(minted.accessToken, "PixelRoll");
      else rootPath = m.id === "dropbox" && minted.facts.access === "full" ? "PixelRoll" : "";
      failureDomain = { provider: COMPANY[m.id] ?? m.id, account: minted.facts.accountEmail ?? ref, access: minted.facts.access ?? "app" };
    }
    // Prove it: write and delete a small file.
    const minted = await mintCredential(env.INTEGRATIONS_WORKER, org, ref, requestId);
    const adapter = adapterFrom(minted, { label, rootPath: m.id === "google-drive" ? "" : rootPath, ...(m.id === "google-drive" ? { folderId: rootPath } : {}) });
    const probe = await adapter.put(CHECK_KEY, new TextEncoder().encode(`pixelroll ${new Date().toISOString()}`), "text/plain");
    await adapter.delete(probe.path);
  } catch (err) {
    // A credential stored for a connection that never came to be is revoked,
    // not left in custody. (A Drive grant is revoked too: the user reconnects.)
    if (ref) await revokeCredential(env.INTEGRATIONS_WORKER, org, ref, requestId).catch(() => undefined);
    return fail(err, requestId);
  }
  if (!ref) return errorResponse("internal_error", "No credential", 500, requestId);

  const now = Date.now();
  const id = newId("con", now);
  await scope.insert("storage_connection", {
    id,
    provider: m.id,
    integration_ref: ref,
    label,
    root_path: rootPath,
    role,
    cap_bytes: capBytes,
    priority,
    failure_domain: JSON.stringify(failureDomain),
    created_at: now,
    updated_at: now,
  });
  if (env.POOL_LEDGER) await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call({ op: "set", connectionId: id, capBytes, usedBytes: 0 });
  await saveHealth(env, ctx, id, { created_by: actorId, alert_email: actor.email, checked_at: now });
  const row = (await scope.first<ConnectionRow>("storage_connection", { id }))!;
  await audit(env, ctx, "storage.connection.created", row, `Storage connection "${row.label}" added`, { actor, requestId, payload: { role: row.role } });
  return successResponse(toWire(row, await healthOf(env, ctx, id)), requestId, 201);
}

export async function handleConnection(request: Request, env: Env, org: string, connectionId: string, actor: Actor, requestId: string): Promise<Response> {
  const actorId = actor.id;
  const ctx = await tenant(env, org, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(env, ctx);
  const row = await scope.first<ConnectionRow>("storage_connection", { id: connectionId, state: { not: "removed" } });
  if (!row) return errorResponse("not_found", "No such connection", 404, requestId);

  if (request.method === "GET") return successResponse(toWire(row, await healthOf(env, ctx, connectionId)), requestId);

  if (request.method === "PATCH") {
    const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const patch: Record<string, string | number | null> = { updated_at: Date.now() };
    if (typeof b.label === "string" && b.label.trim()) patch.label = b.label.trim().slice(0, 80);
    if (b.role !== undefined) {
      if (!ROLES.includes(b.role as (typeof ROLES)[number])) return errorResponse("validation_failed", "role is primary, backup or spare", 400, requestId);
      if (row.role === "primary" && b.role !== "primary") {
        const primaries = await scope.count("storage_connection", { role: "primary", state: { not: "removed" } });
        if (primaries <= 1) return errorResponse("policy_invalid", "A library keeps at least one primary", 409, requestId);
      }
      patch.role = b.role as string;
    }
    if (b.capBytes !== undefined) patch.cap_bytes = Number.isInteger(b.capBytes) && (b.capBytes as number) > 0 ? (b.capBytes as number) : null;
    if (b.priority !== undefined) {
      if (!Number.isInteger(b.priority) || (b.priority as number) < 1 || (b.priority as number) > 9) return errorResponse("validation_failed", "priority is 1..9", 400, requestId);
      patch.priority = b.priority as number;
    }
    if (b.state !== undefined) {
      if (b.state !== "active" && b.state !== "paused") return errorResponse("validation_failed", "state is active or paused", 400, requestId);
      patch.state = b.state;
    }
    await scope.update("storage_connection", { id: connectionId }, patch);
    if (patch.cap_bytes !== undefined && env.POOL_LEDGER) {
      const ledger = ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL);
      const u = await ledger.call<{ usedBytes: number }>({ op: "usage", connectionId });
      await ledger.call({ op: "set", connectionId, capBytes: patch.cap_bytes as number | null, usedBytes: u.usedBytes });
    }
    const changed = Object.keys(patch).filter((k) => k !== "updated_at");
    if (changed.length) await audit(env, ctx, "storage.connection.updated", row, `Storage connection "${row.label}" changed`, { actor, requestId, payload: { changed } });
    return successResponse(toWire((await scope.first<ConnectionRow>("storage_connection", { id: connectionId }))!, await healthOf(env, ctx, connectionId)), requestId);
  }

  if (request.method === "DELETE") {
    const held = await indexScope(env, ctx).count("photos_replica", { connection_id: connectionId, state: { in: ["ok", "suspect", "pending"] } });
    if (held > 0) return errorResponse("not_drained", `This connection still holds ${held} copies; drain it first`, 409, requestId);
    if (row.role === "primary") {
      const primaries = await scope.count("storage_connection", { role: "primary", state: { not: "removed" } });
      const others = await scope.count("storage_connection", { state: { not: "removed" } });
      if (primaries <= 1 && others > 1) return errorResponse("policy_invalid", "Make another connection primary first", 409, requestId);
    }
    await scope.update("storage_connection", { id: connectionId }, { state: "removed", updated_at: Date.now() });
    await revokeCredential(env.INTEGRATIONS_WORKER, org, row.integration_ref, requestId).catch(() => undefined);
    // Nobody is to be written to about a connection that is gone.
    await saveHealth(env, ctx, connectionId, { alert_email: null });
    await audit(env, ctx, "storage.connection.removed", row, `Storage connection "${row.label}" removed`, { actor, requestId });
    return successResponse({ id: connectionId, state: "removed" }, requestId);
  }
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}
