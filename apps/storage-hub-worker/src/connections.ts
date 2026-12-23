import { controlScope, newId, resolveTenant, type TenantContext } from "@saas/photos-db";
import type { StorageConnection } from "@saas/contracts/photos";
import { createBoxFolder, createDriveFolder, createPCloudFolder, s3PresetForEndpoint } from "@saas/storage-adapters";
import { adapterForRow, CustodyError, FOLDER_BY_ID, mintCredential, revokeCredential, storeCredential } from "./custody.js";
import { audit } from "./alerts.js";
import type { Env } from "./env.js";
import { saveHealth } from "./health.js";
import { indexer } from "./file-indexer.js";
import { chooseFolder, HOME_AGENT } from "./home-agent.js";
import { errorResponse, successResponse } from "./http.js";
import { wakeKeeper } from "./keeper.js";
import { overLimit } from "./limits.js";
import { manifest, MANIFESTS } from "./manifests.js";
import { connectionAdapter } from "./objects.js";
import { ledgerFor } from "./pool-ledger.js";
import type { ConnectionUsage } from "./ledger.js";
import { DEFAULT_POOL, fillOf, HIGH_WATER } from "./placement.js";

// Storage connections (design §2.2, §3; PX-16): list and add. Adding one
// proves it works: a small file is written and deleted before the row exists.
// What is done to one that exists is in manage.ts.

export const CONNECTIONS_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections$/;
/** Who runs a provider, for spreading copies: one outage or one lost account takes all of it. */
const COMPANY: Record<string, string> = { "google-drive": "google", onedrive: "microsoft", "azure-blob": "microsoft" };
export const ROLES = ["primary", "backup", "spare"] as const;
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

/** Where a connection's copies would be lost together, and the account and access it was made with. */
export interface Domain {
  provider?: string;
  account?: string;
  location?: string;
  access?: string;
  /** Folders at home: the ids of this one and of those it lies in. */
  folders?: string[];
}

export const domainOfRow = (r: Pick<ConnectionRow, "failure_domain">): Domain => JSON.parse(r.failure_domain || "{}") as Domain;

/** The failure domain a credential's facts describe. */
export function domainOf(provider: string, facts: Record<string, unknown>, ref: string): Domain {
  if (provider === "s3-compatible") {
    // Two regions of one service are one provider in different places, so a
    // known service is named by its preset, not by its host.
    const host = new URL(String(facts.endpoint)).host;
    return { provider: `s3:${s3PresetForEndpoint(String(facts.endpoint))?.id ?? host}`, account: `${host}/${String(facts.bucket)}`, location: host };
  }
  if (provider === "azure-blob") return { provider: COMPANY[provider]!, account: `${String(facts.account)}/${String(facts.container)}`, location: new URL(String(facts.url)).host };
  if (provider === "webdav") {
    const host = new URL(String(facts.url)).host;
    return { provider: `webdav:${host}`, account: `${String(facts.username)}@${host}`, location: host };
  }
  return { provider: COMPANY[provider] ?? provider, account: typeof facts.accountEmail === "string" ? facts.accountEmail : ref, access: typeof facts.access === "string" ? facts.access : "app", ...(provider === "pcloud" ? { location: facts.apiHost === "eapi.pcloud.com" ? "Europe" : "United States" } : {}) };
}

/** Over the high-water mark, by its own limit or the provider's. */
const nearlyFull = (u: ConnectionUsage): boolean => u.full || (fillOf({ capBytes: u.capBytes, usedBytes: u.usedBytes, quotaUsed: u.quotaUsed, quotaTotal: u.quotaTotal }) ?? 0) >= HIGH_WATER;

/** What the ledger has for each of a tenant's connections; none where it cannot be asked. */
export async function usageOf(env: Env, ctx: TenantContext): Promise<Map<string, ConnectionUsage>> {
  if (!env.POOL_LEDGER) return new Map();
  const all = await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call<ConnectionUsage[]>({ op: "all" }).catch(() => []);
  return new Map((Array.isArray(all) ? all : []).map((u) => [u.connectionId, u]));
}

export function healthOf(env: Env, ctx: TenantContext, connectionId: string): Promise<HealthRow | null> {
  return controlScope(env, ctx).first<HealthRow>("storage_connection_health", { connection_id: connectionId });
}

export function toWire(r: ConnectionRow, h: HealthRow | null = null, u: ConnectionUsage | null = null): StorageConnection {
  const domain = domainOfRow(r);
  const oauth = manifest(r.provider)?.connect === "oauth";
  return {
    id: r.id,
    provider: r.provider,
    label: r.label,
    // Without a name for the account the domain holds a credential ref, which is nobody's to see.
    account: domain.account && !domain.account.startsWith("isc_") ? domain.account : null,
    ...(r.provider === HOME_AGENT ? { agentId: r.integration_ref } : {}),
    access: oauth ? (domain.access ?? "app") : null,
    rootPath: FOLDER_BY_ID.has(r.provider) ? "" : r.root_path,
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
    failureDomain: { provider: domain.provider ?? null, location: domain.location ?? null },
    quotaUsed: r.quota_used,
    quotaTotal: r.quota_total,
    usedBytes: u?.usedBytes ?? null,
    nearlyFull: u !== null && nearlyFull(u),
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

export async function tenant(env: Env, org: string, actorId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  return ctx ?? errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
}

export function fail(err: unknown, requestId: string): Response {
  if (err instanceof CustodyError) return errorResponse(err.code, err.message, err.status, requestId);
  return errorResponse("connection_check_failed", `The connection did not accept a test file: ${err instanceof Error ? err.message : String(err)}`, 422, requestId);
}

/**
 * The connection that sees a file just written through a new one: they are one
 * folder, whatever their addresses say (a bucket can have several names). Copies
 * on both would be one copy. `silent`: one that could not be asked, and may be it.
 * `not` is the connection being moved. `told`: one that is known to be another place, and need not be asked.
 */
export async function sharing(env: Env, ctx: TenantContext, provider: string, mark: string, requestId: string, opts: { not?: string; told?: (r: ConnectionRow) => boolean } = {}): Promise<{ same: string | null; silent: string | null }> {
  const rows = await controlScope(env, ctx).select<ConnectionRow>("storage_connection", { state: { not: "removed" }, ...(opts.not ? { id: { not: opts.not } } : {}) });
  const asked = await Promise.all(rows.map((r) => connectionAdapter(env, ctx, r.id, requestId).then((c) => c.adapter.find(mark)).then((f) => ({ r, seen: f !== null }), () => ({ r, seen: null }))));
  // A bucket can be had through several services' names and through WebDAV; a drive only through its own sign-in.
  const alike = (r: ConnectionRow) => r.provider === provider || (manifest(r.provider)?.connect === "keys" && manifest(provider)?.connect === "keys");
  return { same: asked.find((a) => a.seen)?.r.label ?? null, silent: asked.find((a) => a.seen === null && alike(a.r) && !opts.told?.(a.r))?.r.label ?? null };
}

export async function handleConnections(request: Request, env: Env, org: string, actor: Actor, requestId: string): Promise<Response> {
  const actorId = actor.id;
  const ctx = await tenant(env, org, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const scope = controlScope(env, ctx);
  if (request.method === "GET") {
    const rows = await scope.select<ConnectionRow>("storage_connection", { state: { not: "removed" } }, { orderBy: [["created_at", "asc"]] });
    const used = await usageOf(env, ctx);
    const health = new Map((await scope.select<HealthRow>("storage_connection_health")).map((h) => [h.connection_id, h]));
    return successResponse(rows.map((r) => toWire(r, health.get(r.id) ?? null, used.get(r.id) ?? null)), requestId);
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

  const refused = await overLimit(env, ctx, actorId, requestId);
  if (refused) {
    // The sign-in was for this connection alone.
    if (typeof b.integrationRef === "string") await revokeCredential(env.INTEGRATIONS_WORKER, org, b.integrationRef, requestId).catch(() => undefined);
    return refused;
  }

  let ref: string | undefined;
  let rootPath = "";
  let failureDomain: Domain;
  let atHome: Awaited<ReturnType<typeof chooseFolder>> | null = null;
  try {
    if (m.connect === "agent") {
      atHome = await chooseFolder(env, ctx, b, "pixelroll");
      ref = atHome.ref;
      rootPath = atHome.rootPath;
      failureDomain = atHome.domain;
    } else if (m.connect === "keys") {
      const stored = await storeCredential(env.INTEGRATIONS_WORKER, m.id, org, actorId, (b.credentials ?? {}) as Record<string, unknown>, requestId);
      ref = stored.ref;
      rootPath = typeof b.rootPath === "string" ? b.rootPath.replace(/^\/+|\/+$/g, "").slice(0, 200) : "pixelroll";
      failureDomain = domainOf(m.id, stored.facts, ref);
    } else {
      if (typeof b.integrationRef !== "string") return errorResponse("validation_failed", `integrationRef from the ${m.displayName} sign-in is required`, 400, requestId);
      ref = b.integrationRef;
      const minted = await mintCredential(env.INTEGRATIONS_WORKER, org, ref, requestId);
      if (minted.kind !== "oauth" || minted.provider !== m.id) return errorResponse("validation_failed", `Not a ${m.displayName} credential`, 400, requestId);
      // Drive, Box and pCloud address its folder by id. Dropbox's App folder app and OneDrive
      // are in their own folder already.
      if (m.id === "google-drive") rootPath = await createDriveFolder(minted.accessToken, "PixelRoll");
      else if (m.id === "box") rootPath = await createBoxFolder(minted.accessToken, "PixelRoll");
      else if (m.id === "pcloud") rootPath = await createPCloudFolder(minted.accessToken, minted.facts.apiHost ?? "", "PixelRoll");
      else rootPath = m.id === "dropbox" && minted.facts.access === "full" ? "PixelRoll" : "";
      failureDomain = domainOf(m.id, minted.facts, ref);
    }
    // Prove it: write and delete a small file.
    const adapter = atHome?.adapter ?? adapterForRow(await mintCredential(env.INTEGRATIONS_WORKER, org, ref, requestId), { id: label, provider: m.id, root_path: rootPath });
    if (atHome?.readOnly) await adapter.list({ limit: 1 });
    else {
      const mark = `${CHECK_KEY}-${crypto.randomUUID()}`;
      const probe = await adapter.put(mark, new TextEncoder().encode(`pixelroll ${new Date().toISOString()}`), "text/plain");
      const { same, silent } = await sharing(env, ctx, m.id, mark, requestId);
      await adapter.delete(probe.path);
      if (same) throw new CustodyError(409, "same_place", `That is the folder "${same}" already uses. Two connections to one folder keep one copy, not two`);
      if (silent && b.separate !== true) throw new CustodyError(409, "place_unknown", `"${silent}" does not answer, so PixelRoll cannot tell whether this is the same storage. Try again when it does, or confirm that this is another place`);
    }
  } catch (err) {
    // A credential stored for a connection that never came to be is revoked,
    // not left in custody. (A Drive grant is revoked too: the user reconnects.)
    if (ref && !atHome) await revokeCredential(env.INTEGRATIONS_WORKER, org, ref, requestId).catch(() => undefined);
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
    // Read last: a line at home is slow, and the machine may be off.
    ...(atHome ? { tier: "cold", mode: atHome.readOnly ? "ro" : "rw" } : {}),
    created_at: now,
    updated_at: now,
  });
  if (env.POOL_LEDGER) await ledgerFor(env.POOL_LEDGER, ctx.tenantId, DEFAULT_POOL).call({ op: "set", connectionId: id, capBytes, usedBytes: 0 });
  await saveHealth(env, ctx, id, { created_by: actorId, alert_email: actor.email, checked_at: now });
  await indexer(env, ctx, id, { op: "ensure" });
  const row = (await scope.first<ConnectionRow>("storage_connection", { id }))!;
  await audit(env, ctx, "storage.connection.created", row, `Storage connection "${row.label}" added`, { actor, requestId, payload: { role: row.role } });
  // A backup keeps a copy of every photo, the ones that are here already included.
  await wakeKeeper(env, ctx.tenantId, { survey: "connection_added" });
  return successResponse(toWire(row, await healthOf(env, ctx, id)), requestId, 201);
}
