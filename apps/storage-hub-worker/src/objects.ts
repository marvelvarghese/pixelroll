import { contextForTenant, controlScope, indexScope, type TenantContext } from "@saas/photos-db";
import { AdapterError, readFirst, type StorageAdapter } from "@saas/storage-adapters";
import { adapterForRow, CustodyError, mintCredential } from "./custody.js";
import type { Env } from "./env.js";
import { governed, governorFor, runner, type GovernorClient } from "./governed.js";
import { PRIORITY, type Reported } from "./governor.js";
import { breakerChanged } from "./health.js";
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
//   POST /v1/internal/tenants/{ten}/objects:read-first  {replicas: [{connectionId, path}], range?: {offset, length}}

export const OBJECT_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})\/objects$/;
export const READ_FIRST_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/objects:read-first$/;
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
    adapter = adapterForRow(await mintCredential(env.INTEGRATIONS_WORKER, ctx.orgId, row.integration_ref, requestId, opts.minSeconds), row);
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
function priorityOf(request: Request): number {
  const p = request.headers.get("x-storage-priority");
  return p === "background" || p === "repair" ? PRIORITY[p] : PRIORITY.interactive;
}

async function context(env: Env, tenantId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  return ctx ?? errorResponse("tenant_not_found", "No such tenant", 404, requestId);
}

function custodyError(err: unknown, requestId: string): Response {
  if (err instanceof CustodyError) return errorResponse(err.code, err.message, err.status, requestId);
  if (err instanceof AdapterError) {
    const [code, status] = ADAPTER_CODES[err.code] ?? ["upstream_error", 502];
    return errorResponse(code, err.message, status, requestId);
  }
  if (err instanceof LedgerError && err.code === "quota_exceeded") return errorResponse("quota_exceeded", "This connection has no room for the file", 409, requestId);
  return errorResponse("upstream_error", String(err), 502, requestId);
}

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
    return custodyError(err, requestId);
  }
}

export async function handleReadFirst(request: Request, env: Env, tenantId: string, requestId: string): Promise<Response> {
  const ctx = await context(env, tenantId, requestId);
  if (ctx instanceof Response) return ctx;
  const body = (await request.json().catch(() => null)) as { replicas?: { connectionId?: unknown; path?: unknown }[]; range?: { offset?: unknown; length?: unknown } } | null;
  const want = (body?.replicas ?? []).filter((r) => typeof r.connectionId === "string" && typeof r.path === "string").slice(0, 8);
  if (want.length === 0) return errorResponse("validation_failed", "replicas: [{connectionId, path}]", 400, requestId);
  const range = body?.range;
  const whole = (n: unknown, min: number): n is number => Number.isSafeInteger(n) && (n as number) >= min;
  if (range && !(whole(range.offset, 0) && whole(range.length, 1))) return errorResponse("validation_failed", "range: {offset, length}", 400, requestId);
  const opened = await Promise.allSettled(want.map((r) => connectionAdapter(env, ctx, r.connectionId as string, requestId, { priority: priorityOf(request) })));
  const replicas = opened.flatMap((o, i) => (o.status === "fulfilled" ? [{ adapter: o.value.adapter, path: want[i]!.path as string }] : []));
  if (replicas.length === 0) return errorResponse("not_found", "No replica's connection is usable", 404, requestId);
  try {
    const w = await readFirst(replicas, range ? { offset: range.offset as number, length: range.length as number } : undefined);
    return new Response(w.response.body, {
      headers: {
        "content-type": w.response.headers.get("content-type") ?? "application/octet-stream",
        "x-pixelroll-replica": w.connection,
        "x-pixelroll-replica-latency-ms": String(w.latencyMs),
      },
    });
  } catch {
    return errorResponse("not_found", "No replica answered with the bytes", 404, requestId);
  }
}
