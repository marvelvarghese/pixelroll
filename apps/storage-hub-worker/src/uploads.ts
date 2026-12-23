import { contextForTenant } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { LedgerError } from "./ledger.js";
import { ledgerFor } from "./pool-ledger.js";
import { readFacts } from "./facts.js";
import { DEFAULT_POOL, groupsFor, layoutOf, place as placeIn, roleGroups } from "./placement.js";
import { UPLOAD_DAYS, type UploadOp, type UploadStatus } from "./upload-session.js";

// Large uploads, for photos-worker (large-uploads design §2): it knows whose
// upload it is and what it becomes; here is where the bytes go. Internal: the
// edge never forwards these.
//
//   POST   /v1/internal/tenants/{ten}/uploads/{ups}            {assetId, key, sizeBytes, contentType, facts?, origin?, source?}: chooses a connection, reserves the space
//   GET    …/uploads/{ups}?quiet=1                             how it stands; `quiet` first stops a request that is still sending
//   POST   …/uploads/{ups}/links                               {parts}: where the client sends bytes by itself
//   PUT    …/uploads/{ups}/content?offset=…&mode=skip|keep|exact  bytes, passed on as they come
//   POST   …/uploads/{ups}/complete                            {sha1}
//   POST   …/uploads/{ups}/forget                              its photo is recorded
//   DELETE …/uploads/{ups}                                     not wanted; nothing is left of it

export const UPLOAD_SESSION_RE = /^\/v1\/internal\/tenants\/(ten_[0-9A-HJKMNP-TV-Z]{26})\/uploads\/(ups_[0-9A-HJKMNP-TV-Z]{26})(?:\/(links|content|complete|forget))?$/;
const CONNECTION_ID_RE = /^con_[0-9A-HJKMNP-TV-Z]{26}$/;
const KEY_RE = /^[A-Za-z0-9._\-/]{1,512}$/;
const DAY = 24 * 60 * 60 * 1000;
const PARTS_PER_CALL = 100;

export interface OpenedUpload extends UploadStatus {
  connectionId: string;
  /** Copies the photo is owed in all, this one included. */
  wanted: number;
}

function session(env: Env, tenantId: string, uploadId: string) {
  const ns = env.UPLOAD_SESSION!;
  return ns.get(ns.idFromName(`${tenantId}:${uploadId}`));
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
  const b = ((await request.json().catch(() => null)) ?? {}) as { assetId?: unknown; key?: unknown; sizeBytes?: unknown; contentType?: unknown; facts?: unknown; origin?: unknown; source?: { connectionId?: unknown; ref?: unknown }; background?: unknown };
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
  let conns = layout.conns;
  if (conns.length === 0) return errorResponse("no_connections", "Add a storage connection before uploading", 409, requestId);
  // By its library's policy, as a small file is (store.ts). Only the first copy is
  // made during the upload; one that is to be cut into shards starts whole too.
  const about = readFacts(JSON.stringify(b.facts ?? null), bytes);
  const by = about ? groupsFor(layout.policyOf(about.libraryId), about.facts, layout.pools, conns, Date.now()) : { groups: roleGroups(conns), spread: "provider" as const, erasure: undefined };
  const groups = by.erasure && by.groups.length === 0 ? [{ from: layout.pools.get(by.erasure.pool)?.members ?? [], count: 2, pool: by.erasure.pool }] : by.groups;
  const place = (id: string, n: number, among: typeof conns) => placeIn(id, n, among, groups, by.spread);
  const { wanted } = place(assetId, bytes, conns);
  const ledger = env.POOL_LEDGER ? ledgerFor(env.POOL_LEDGER, tenantId, DEFAULT_POOL) : null;
  const full = () => errorResponse("quota_exceeded", "No connection has room for this file", 409, requestId);
  // One that would take a small file is only too full for this one.
  let refused: Response | null = place(assetId, bytes, conns).targets.length === 0 && place(assetId, 1, conns).targets.length > 0 ? full() : null;
  // The first connection that has the room and takes a file this large.
  while (conns.length) {
    const connectionId = place(assetId, bytes, conns).targets[0];
    if (!connectionId) break;
    conns = conns.filter((c) => c.id !== connectionId);
    let reservationId: string | null = null;
    try {
      // Held for longer than the upload may take, and given back when it ends.
      if (ledger) reservationId = (await ledger.call<{ id: string }>({ op: "reserve", connectionId, bytes, ttlMs: (UPLOAD_DAYS + 2) * DAY })).id;
    } catch (err) {
      if (!(err instanceof LedgerError)) throw err;
      refused ??= full();
      continue;
    }
    const out = await ask(env, tenantId, uploadId, { op: "open", who: { tenantId, connectionId }, key, sizeBytes: bytes, contentType, reservationId, ...(typeof origin === "string" ? { origin } : {}), ...(source ? { source: { connectionId: source.connectionId as string, ref: source.ref as string } } : {}), ...(b.background === true ? { background: true } : {}) }, requestId);
    if (!(out instanceof Response)) return successResponse({ ...out.data, connectionId, wanted } satisfies OpenedUpload, requestId, 201);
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
