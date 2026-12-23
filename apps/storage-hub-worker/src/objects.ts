import { contextForTenant, controlScope, indexScope, isAdopted, type TenantContext } from "@saas/photos-db";
import { AdapterError, type StorageAdapter } from "@saas/storage-adapters";
import { adapterForRow, CustodyError, mintCredential } from "./custody.js";
import type { Env } from "./env.js";
import { governed, governorFor, runner, type GovernorClient } from "./governed.js";
import { PRIORITY, type Reported } from "./governor.js";
import { breakerChanged } from "./health.js";
import { HOME_AGENT, homeAdapter } from "./home-agent.js";
import { errorResponse, successResponse } from "./http.js";
import { LedgerError } from "./ledger.js";
import { manifest } from "./manifests.js";
import { giveBack, withRoom } from "./space.js";

// Internal object routes (service binding only; api-edge never forwards
// /v1/internal/…): photos-worker reads and writes a tenant's files on a
// connection by id. Credentials are minted from custody per call.
//
//   PUT  /v1/internal/tenants/{ten}/connections/{con}/objects?key=…   body: bytes
//        with &path=…, the file at that path is replaced; `key` is used if it is gone
//   GET  /v1/internal/tenants/{ten}/connections/{con}/objects?path=…
//   DELETE /v1/internal/tenants/{ten}/connections/{con}/objects?path=…&size=…   what is not there is not an error
// Reading a photo wherever it is: read.ts.

export const OBJECT_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})\/objects$/;
const KEY_RE = /^[A-Za-z0-9._\-/]{1,512}$/;
const MAX_INTERNAL_BYTES = 95 * 1024 * 1024;

interface ConnectionRow {
  id: string;
  provider: string;
  integration_ref: string;
  label: string;
  root_path: string;
  state: string;
  mode: string;
}

/** A connection's governor; null where the Durable Object is not bound. */
export function governorOf(env: Env, ctx: TenantContext, row: { id: string; provider: string }): GovernorClient | null {
  const hint = manifest(row.provider)?.capabilities.rateLimitHint;
  return env.CONNECTION_GOVERNOR && hint ? governorFor(env.CONNECTION_GOVERNOR, ctx.tenantId, row.id, hint) : null;
}

/**
 * The adapter for a tenant's connection, with a credential minted for this
 * call and every request paced by the connection's governor. A check a person
 * asked for is `ungoverned`: it must reach a connection whose breaker is open.
 */
export async function connectionAdapter(env: Env, ctx: TenantContext, connectionId: string, requestId: string, opts: { priority?: number; ungoverned?: boolean; minSeconds?: number } = {}): Promise<{ adapter: StorageAdapter; row: ConnectionRow }> {
  const row = await controlScope(env, ctx).first<ConnectionRow>("storage_connection", { id: connectionId });
  if (!row || row.state === "removed") throw new CustodyError(404, "not_found", "No such connection");
  const governor = governorOf(env, ctx, row);
  const onTransition = (t: NonNullable<Reported["transition"]>) => breakerChanged(env, ctx, row.id, t.to, t.reason);
  let adapter: StorageAdapter;
  try {
    adapter = row.provider === HOME_AGENT ? await homeAdapter(env, ctx, row) : adapterForRow(await mintCredential(env.INTEGRATIONS_WORKER, ctx.orgId, row.integration_ref, requestId, opts.minSeconds), row);
  } catch (err) {
    // The provider took the grant back: no request was made, but the breaker must know.
    if (governor && err instanceof CustodyError && err.code === "connection_tripped") {
      const r = await governor.report(null, "auth").catch(() => null);
      if (r?.transition) await onTransition(r.transition).catch(() => undefined);
    }
    throw err;
  }
  const pace = { ...(opts.priority === undefined ? {} : { priority: opts.priority }), onTransition };
  return { adapter: governor && !opts.ungoverned ? governed(adapter, runner(governor, pace)) : adapter, row };
}

/** photos-worker says when a call can wait: repair, or background work such as a scrub. */
export function priorityOf(request: Request): number {
  const p = request.headers.get("x-storage-priority");
  return p === "background" || p === "repair" ? PRIORITY[p] : PRIORITY.interactive;
}

async function context(env: Env, tenantId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  return ctx ?? errorResponse("tenant_not_found", "No such tenant", 404, requestId);
}

/** What went wrong with a provider or a credential, as an answer. */
export function refusal(err: unknown, requestId: string): Response {
  if (err instanceof CustodyError) return errorResponse(err.code, err.message, err.status, requestId);
  if (err instanceof AdapterError) {
    const [code, status] = ADAPTER_CODES[err.code] ?? ["upstream_error", 502];
    return errorResponse(code, err.message, status, requestId);
  }
  if (err instanceof LedgerError && err.code === "quota_exceeded") return errorResponse("quota_exceeded", "This connection has no room for the file", 409, requestId);
  return errorResponse("upstream_error", String(err), 502, requestId);
}

/** The person's own file (PXM-1): read, and nothing else. */
const adopted = (requestId: string) => errorResponse("adopted_file", "This file was there before PixelRoll and is not changed or deleted", 409, requestId);

/** The API's word for a provider's failure (storage-hub design §2). */
const ADAPTER_CODES: Partial<Record<AdapterError["code"], [string, number]>> = {
  auth: ["connection_tripped", 409],
  scope: ["scope_insufficient", 403],
  throttled: ["provider_rate_limited", 429],
  quota: ["quota_exceeded", 409],
};

export async function handleObject(request: Request, env: Env, tenantId: string, connectionId: string, requestId: string): Promise<Response> {
  const ctx = await context(env, tenantId, requestId);
  if (ctx instanceof Response) return ctx;
  const url = new URL(request.url);
  try {
    const { adapter, row } = await connectionAdapter(env, ctx, connectionId, requestId, { priority: priorityOf(request) });
    if (request.method === "PUT") {
      if (row.mode !== "rw" && row.mode !== "append") return errorResponse("connection_read_only", "Connection does not take writes", 409, requestId);
      const key = url.searchParams.get("key") ?? "";
      if (!KEY_RE.test(key) || key.includes("..")) return errorResponse("validation_failed", "Invalid key", 400, requestId);
      const body = new Uint8Array(await request.arrayBuffer());
      if (body.byteLength > MAX_INTERNAL_BYTES) return errorResponse("payload_too_large", "Too large for one request", 413, requestId);
      const type = request.headers.get("content-type") ?? "application/octet-stream";
      const path = url.searchParams.get("path");
      if (path && (await isAdopted(indexScope(env, ctx), connectionId, path))) return adopted(requestId);
      // Where a file is known by an id, one that was deleted cannot be written to again.
      const old = path ? await adapter.head(path) : null;
      const stored = await withRoom(env, ctx, connectionId, body.byteLength, () => (old ? adapter.overwrite(path!, body, type) : adapter.put(key, body, type)));
      if (old) await giveBack(env, ctx, connectionId, old.sizeBytes);
      return successResponse(stored, requestId, 201);
    }
    if (request.method === "DELETE") {
      const path = url.searchParams.get("path") ?? "";
      if (!path || path.length > 512) return errorResponse("validation_failed", "Invalid path", 400, requestId);
      if (row.mode !== "rw") return errorResponse("connection_read_only", "Connection does not take deletes", 409, requestId);
      if ((await indexScope(env, ctx).count("photos_replica", { connection_id: connectionId, path, locked_until: { gt: Date.now() } })) > 0) return errorResponse("locked", "This copy is locked against removal", 409, requestId);
      if (await isAdopted(indexScope(env, ctx), connectionId, path)) return adopted(requestId);
      await adapter.delete(path);
      const bytes = Number(url.searchParams.get("size") ?? 0);
      if (Number.isSafeInteger(bytes)) await giveBack(env, ctx, connectionId, bytes);
      return successResponse({ deleted: true }, requestId);
    }
    if (request.method === "GET") {
      const path = url.searchParams.get("path") ?? "";
      if (!path || path.length > 512) return errorResponse("validation_failed", "Invalid path", 400, requestId);
      if (url.searchParams.get("head") === "1") {
        const head = await adapter.head(path);
        return head ? successResponse(head, requestId) : errorResponse("not_found", "Object not found", 404, requestId);
      }
      const res = await adapter.get(path);
      if (!res) return errorResponse("not_found", "Object not found", 404, requestId);
      return new Response(res.body, { headers: { "content-type": res.headers.get("content-type") ?? "application/octet-stream", "x-pixelroll-replica": connectionId } });
    }
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  } catch (err) {
    return refusal(err, requestId);
  }
}
