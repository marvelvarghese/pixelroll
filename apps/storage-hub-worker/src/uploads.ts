import { contextForTenant } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { LedgerError } from "./ledger.js";
import { ledgerFor } from "./pool-ledger.js";
import { readFacts } from "./facts.js";
import { DEFAULT_POOL, groupsFor, layoutOf, place, roleGroups, wholeGroups } from "./placement.js";
import { RESERVED_MS, type UploadOp, type UploadStatus } from "./upload-session.js";

// Large uploads, for photos-worker (large-uploads design §2): it knows whose
// upload it is and what it becomes; here is where the bytes go. Internal: the
// edge never forwards these.
//
//   POST   /v1/internal/tenants/{ten}/uploads/{ups}            {assetId, key, sizeBytes, contentType, facts?, origin?, source?}: chooses a connection by the library's policy, or by role, and reserves the space
//   GET    …/uploads/{ups}?quiet=1                             how it stands; `quiet` first stops a request that is still sending
//   POST   …/uploads/{ups}/links                               {parts}: where the client sends bytes by itself
//   PUT    …/uploads/{ups}/content?offset=…&mode=skip|keep|exact  bytes, passed on as they come
//   POST   …/uploads/{ups}/complete                            {sha1}
//   POST   …/uploads/{ups}/forget                              its photo is recorded
//   DELETE …/uploads/{ups}                                     not wanted; nothing is left of it

export const UPLOAD_SESSION_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/uploads\/(ups_[0-9A-HJKMNP-TV-Z]{26})(?:\/(links|content|complete|forget))?$/;
const CONNECTION_ID_RE = /^con_[0-9A-HJKMNP-TV-Z]{26}$/;
const KEY_RE = /^[A-Za-z0-9._\-/]{1,512}$/;
const PARTS_PER_CALL = 100;

export interface OpenedUpload extends UploadStatus {
  connectionId: string;
  /** Copies the photo is owed in all, this one included. */
  wanted: number;
  /** What else its policy asks of the keeper, once it is recorded. */
  lock?: true;
  shards?: true;
}

function session(env: Env, tenantId: string, uploadId: string) {
  const ns = env.UPLOAD_SESSION!;
  return ns.get(ns.idFromName(`${tenantId}:${uploadId}`));
}

/** Ends a session, by its whole name, and keeps nothing of it. */
export async function endSession(env: Env, name: string, files: boolean): Promise<void> {
  const ns = env.UPLOAD_SESSION;
  await ns?.get(ns.idFromName(name)).fetch(`https://upload-session.internal/?files=${files ? "delete" : "keep"}`, { method: "DELETE" });
}

/** The session's own answer, in this API's envelope. */
async function ask(env: Env, tenantId: string, uploadId: string, op: UploadOp | { op: "append"; query: string; body: ReadableStream | null }, requestId: string): Promise<{ data: UploadStatus } | Response> {
  const res =
    op.op === "append"
      ? await session(env, tenantId, uploadId).fetch(`https://upload-session.internal/${op.query}`, { method: "PUT", body: op.body, ...(op.body ? { duplex: "half" } : {}) } as RequestInit)
      : await session(env, tenantId, uploadId).fetch("https://upload-session.internal/", { method: "POST", body: JSON.stringify(op) });
  const b = (await res.json()) as { data?: UploadStatus; error?: { code: string; message: string; details?: Record<string, unknown> } };
  if (!res.ok || b.error) return errorResponse(b.error?.code ?? "upstream_error", b.error?.message ?? "The storage did not answer", res.status, requestId, b.error?.details);
  return { data: b.data ?? (null as never) };
}

async function open(request: Request, env: Env, tenantId: string, uploadId: string, requestId: string): Promise<Response> {
  const ctx = await contextForTenant(env, tenantId, "internal:photos-worker");
  if (!ctx) return errorResponse("tenant_not_found", "No such tenant", 404, requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { assetId?: unknown; key?: unknown; sizeBytes?: unknown; contentType?: unknown; origin?: unknown; facts?: unknown; source?: { connectionId?: unknown; ref?: unknown }; background?: unknown };
  const { assetId, key, sizeBytes, contentType, origin, source } = b;
  if (typeof assetId !== "string" || typeof key !== "string" || !KEY_RE.test(key) || key.includes("..") || !Number.isSafeInteger(sizeBytes) || (sizeBytes as number) < 1 || typeof contentType !== "string") {
    return errorResponse("validation_failed", "{assetId, key, sizeBytes, contentType}", 400, requestId);
  }
  // Another of this workspace's connections: the adapter for it is only given within the tenant.
  if (source && (typeof source.connectionId !== "string" || !CONNECTION_ID_RE.test(source.connectionId) || typeof source.ref !== "string" || !source.ref || source.ref.length > 1024)) {
    return errorResponse("validation_failed", "source: {connectionId, ref}", 400, requestId);
  }
  const bytes = sizeBytes as number;
  const layout = await layoutOf(env, ctx);
  let { conns } = layout;
  if (conns.length === 0) return errorResponse("no_connections", "Add a storage connection before uploading", 409, requestId);
  // As for a small file (store.ts); the keeper sees to the copies after the first.
  const about = readFacts(b.facts ? JSON.stringify(b.facts) : null, bytes);
  const by = about ? groupsFor(layout.policyOf(about.libraryId), about.facts, layout.pools, conns, Date.now()) : { groups: roleGroups(conns), spread: "provider" as const, rule: null };
  const groups = wholeGroups(by, layout.pools);
  const placed = (n: number) => place(assetId, n, conns, groups, by.spread);
  const { wanted } = placed(bytes);
  const ledger = env.POOL_LEDGER ? ledgerFor(env.POOL_LEDGER, tenantId, DEFAULT_POOL) : null;
  const full = () => errorResponse("quota_exceeded", "No connection has room for this file", 409, requestId);
  // One that would take a small file is only too full for this one.
  let refused: Response | null = placed(bytes).targets.length === 0 && placed(1).targets.length > 0 ? full() : null;
  // The first connection that has the room and takes a file this large.
  while (conns.length) {
    const connectionId = placed(bytes).targets[0];
    if (!connectionId) break;
    conns = conns.filter((c) => c.id !== connectionId);
    let reservationId: string | null = null;
    try {
      // Held for longer than the upload may take, and given back when it ends.
      if (ledger) reservationId = (await ledger.call<{ id: string }>({ op: "reserve", connectionId, bytes, ttlMs: RESERVED_MS })).id;
    } catch (err) {
      if (!(err instanceof LedgerError)) throw err;
      refused ??= full();
      continue;
    }
    const out = await ask(env, tenantId, uploadId, { op: "open", who: { tenantId, connectionId }, key, sizeBytes: bytes, contentType, reservationId, ...(typeof origin === "string" ? { origin } : {}), ...(source ? { source: { connectionId: source.connectionId as string, ref: source.ref as string } } : {}), ...(b.background === true ? { background: true } : {}) }, requestId);
    if (!(out instanceof Response)) return successResponse({ ...out.data, connectionId, wanted, ...(by.lock ? { lock: true as const } : {}), ...(by.erasure ? { shards: true as const } : {}) } satisfies OpenedUpload, requestId, 201);
    if (ledger && reservationId) await ledger.call({ op: "release", reservationId }).catch(() => undefined);
    refused = out;
  }
  return refused ?? errorResponse("under_replicated", "No connection can take this file", 409, requestId);
}

export async function handleUploadSession(request: Request, env: Env, tenantId: string, uploadId: string, action: string | undefined, requestId: string): Promise<Response> {
  if (!env.UPLOAD_SESSION) return errorResponse("internal_error", "Large uploads are not set up here", 503, requestId);
  if (action === "content") {
    if (request.method !== "PUT") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const q = new URL(request.url).searchParams;
    const offset = q.get("offset") ?? "";
    if (!/^\d{1,15}$/.test(offset)) return errorResponse("validation_failed", "offset: where the bytes go", 400, requestId);
    const out = await ask(env, tenantId, uploadId, { op: "append", query: `?offset=${offset}&mode=${q.get("mode") === "exact" ? "exact" : q.get("mode") === "keep" ? "keep" : "skip"}`, body: request.body }, requestId);
    return out instanceof Response ? out : successResponse(out.data, requestId);
  }
  let op: UploadOp;
  if (action === undefined) {
    if (request.method === "POST") return open(request, env, tenantId, uploadId, requestId);
    if (request.method !== "GET" && request.method !== "DELETE") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    op = request.method === "GET" ? { op: "status", quiet: new URL(request.url).searchParams.get("quiet") === "1" } : { op: "drop" };
  } else {
    if (request.method !== "POST") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    const b = ((await request.json().catch(() => null)) ?? {}) as { parts?: unknown; sha1?: unknown };
    if (action === "links") {
      if (!Array.isArray(b.parts) || b.parts.length > PARTS_PER_CALL || !b.parts.every((n) => Number.isSafeInteger(n) && (n as number) >= 1)) return errorResponse("validation_failed", `parts: up to ${PARTS_PER_CALL} part numbers`, 400, requestId);
      op = { op: "links", parts: b.parts as number[] };
    } else if (action === "complete") op = { op: "complete", sha1: typeof b.sha1 === "string" ? b.sha1 : null };
    else op = { op: "forget" };
  }
  const out = await ask(env, tenantId, uploadId, op, requestId);
  return out instanceof Response ? out : successResponse(out.data, requestId);
}
