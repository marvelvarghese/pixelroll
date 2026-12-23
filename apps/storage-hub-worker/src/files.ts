import type { ConnectionFiles, FileIndexStatus } from "@saas/contracts/photos";
import { controlScope, fileIndex, resolveTenant } from "@saas/photos-db";
import type { Env } from "./env.js";
import { indexer, type IndexStatus } from "./file-indexer.js";
import { errorResponse, successResponse } from "./http.js";

// Browsing what is on a connection, from the file index (storage-hub design §2;
// PXH-11). For owners and admins only: a connection that reads a whole Drive
// shows the names of everything in it.
//
//   GET  …/storage/connections/{con}/files?prefix=2024/&cursor=…&limit=100
//   POST …/storage/connections/{con}/files:refresh   {full?: true}

export const FILES_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})\/files$/;
export const REFRESH_RE = /^\/v1\/organizations\/([^/]+)\/storage\/connections\/(con_[0-9A-HJKMNP-TV-Z]{26})\/files:refresh$/;

const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

export function toStatus(s: IndexStatus | null): FileIndexStatus {
  if (!s) return { state: "waiting", files: null, seen: 0, listedAt: null, currentAt: null, error: null };
  const { phase, files, seen, listedAt, currentAt } = s.state;
  const listing = phase === "start" || phase === "list" || phase === "sweep";
  return { state: listing ? "listing" : "ready", files, seen: listing ? seen : 0, listedAt: iso(listedAt), currentAt: iso(currentAt), error: s.error };
}

const encode = (after: string) => btoa(String.fromCharCode(...new TextEncoder().encode(after)));
function decode(cursor: string): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(cursor), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

export async function handleFiles(request: Request, env: Env, org: string, connectionId: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
  if (!(await controlScope(env, ctx).first("storage_connection", { id: connectionId, state: { not: "removed" } }))) return errorResponse("not_found", "No such connection", 404, requestId);
  const q = new URL(request.url).searchParams;
  const prefix = q.get("prefix") ?? "";
  const after = q.get("cursor") ? decode(q.get("cursor")!) : "";
  const limit = q.get("limit") === null ? 100 : Number(q.get("limit"));
  const fields: Record<string, string[]> = {};
  if (prefix.length > 2000) fields.prefix = ["At most 2000 characters"];
  if (after === null || after.length > 4000) fields.cursor = ["Not a cursor from this list"];
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) fields.limit = ["1 to 500"];
  if (Object.keys(fields).length) return errorResponse("validation_failed", "Invalid query", 400, requestId, { fields });

  // A connection made before there was an index gets one when it is first looked at.
  const [status, page] = await Promise.all([indexer(env, ctx, connectionId, { op: "ensure" }), fileIndex(env, ctx, connectionId).browse(prefix, { after, limit })]);
  const data: ConnectionFiles = {
    prefix,
    entries: page.lines.map((l) => (l.kind === "folder" ? l : { kind: "file", ref: l.ref, name: l.name, sizeBytes: l.sizeBytes, checksum: l.checksum, checksumKind: l.checksumKind, modifiedAt: iso(l.modifiedAt) })),
    cursor: page.after === null ? null : encode(page.after),
    index: toStatus(status),
  };
  return successResponse(data, requestId);
}

/** Looks for changes now; with `full`, lists everything again. */
export async function handleRefresh(request: Request, env: Env, org: string, connectionId: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Set up photos for this workspace first", 404, requestId);
  const row = await controlScope(env, ctx).first<{ state: string }>("storage_connection", { id: connectionId, state: { not: "removed" } });
  if (!row) return errorResponse("not_found", "No such connection", 404, requestId);
  if (row.state === "paused") return errorResponse("connection_paused", "This connection is paused; resume it first", 409, requestId);
  const body = ((await request.json().catch(() => null)) ?? {}) as { full?: unknown };
  return successResponse(toStatus(await indexer(env, ctx, connectionId, { op: "scan", full: body.full === true })), requestId, 202);
}
