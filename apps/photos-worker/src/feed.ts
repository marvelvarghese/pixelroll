import { indexScope, resolveTenant, controlScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { mediaOf, type MediaRow } from "./media.js";

// The native change feed and device cursors (design §1.2, §2.1; PX-20). The
// Immich gateway (and the photos web app later) read changes after a cursor
// and store where each device is, per stream type. The feed is one ordered
// stream per tenant (`photos_change.seq`); a page carries the current state of
// every asset it mentions, so a reader never needs a second call.
//
//   GET  …/photos/libraries/{lib}/changes?after=<seq>&limit=<n>
//   POST …/photos/libraries/{lib}/assets:check   {checksums: [sha1 hex]}
//   GET  …/photos/cursors?device=<id>
//   PUT  …/photos/cursors                        {device, streamType, cursor}
//   DELETE …/photos/cursors?device=<id>          (reset, all stream types)

export const CHANGES_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/changes$/;
export const CHECK_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/assets:check$/;
export const VIEW_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/assets:view$/;
export const CURSORS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/cursors$/;
const DEVICE_RE = /^[\w.:-]{1,128}$/;
const STREAM_RE = /^[A-Za-z0-9]{1,40}$/;

export interface FeedAsset {
  id: string;
  ownerId: string;
  libraryId: string;
  checksumSha1: string;
  kind: string;
  mime: string;
  sizeBytes: number;
  originalName: string | null;
  takenAt: number;
  tz: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  exif: Record<string, unknown> | null;
  geo: { lat: number; lon: number } | null;
  favourite: boolean;
  visibility: string;
  trashedAt: number | null;
  deviceAssetId: string | null;
  deviceId: string | null;
  /** The video of a live photo, when it is an asset of its own (hidden from the timeline). */
  motionAssetId: string | null;
  createdAt: number;
  updatedAt: number;
}

interface AssetRow {
  id: string; owner_id: string; library_id: string; checksum_sha1: string; kind: string; mime: string; size_bytes: number;
  original_name: string | null; taken_at: number; tz: string | null; width: number | null; height: number | null; duration_ms: number | null;
  exif: string | null; geo_lat: number | null; geo_lon: number | null; favourite: number; visibility: string; trashed_at: number | null;
  device_asset_id: string | null; device_id: string | null; created_at: number; updated_at: number;
}

export function feedAsset(r: AssetRow, media?: MediaRow): FeedAsset {
  return {
    id: r.id, ownerId: r.owner_id, libraryId: r.library_id, checksumSha1: r.checksum_sha1, kind: r.kind, mime: r.mime, sizeBytes: r.size_bytes,
    originalName: r.original_name, takenAt: r.taken_at, tz: r.tz, width: r.width, height: r.height, durationMs: r.duration_ms,
    exif: r.exif ? (JSON.parse(r.exif) as Record<string, unknown>) : null,
    geo: r.geo_lat !== null && r.geo_lon !== null ? { lat: r.geo_lat, lon: r.geo_lon } : null,
    favourite: r.favourite === 1, visibility: r.visibility, trashedAt: r.trashed_at, deviceAssetId: r.device_asset_id, deviceId: r.device_id,
    motionAssetId: media?.motion_asset_id ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

async function tenantLib(env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  if (!(await controlScope(env, ctx).first("photos_library", { id: lib }))) return errorResponse("not_found", "No such library", 404, requestId);
  return ctx;
}

export async function handleChanges(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await tenantLib(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const q = new URL(request.url).searchParams;
  const after = Number(q.get("after") ?? 0);
  const limit = Math.min(Math.max(Number(q.get("limit") ?? 500), 1), 1000);
  if (!Number.isInteger(after) || after < 0) return errorResponse("validation_failed", "after: a sequence number", 400, requestId);
  const s = indexScope(env, ctx);
  const changes = await s.select<{ seq: number; entity: string; entity_id: string; op: string; at: number }>(
    "photos_change",
    { library_id: lib, seq: { gt: after } },
    { columns: ["seq", "entity", "entity_id", "op", "at"], orderBy: [["seq", "asc"]], limit },
  );
  const assetIds = [...new Set(changes.filter((c) => c.entity === "asset").map((c) => c.entity_id))];
  const rows = assetIds.length ? await s.select<AssetRow>("photos_asset", { id: { in: assetIds } }) : [];
  const media = await mediaOf(s, assetIds);
  const assets = Object.fromEntries(rows.map((r) => [r.id, feedAsset(r, media.get(r.id))]));
  const last = changes.length ? changes[changes.length - 1]!.seq : after;
  return Response.json({
    data: {
      changes: changes.map((c) => ({ seq: c.seq, entity: c.entity, entityId: c.entity_id, op: c.op, at: c.at })),
      assets,
      cursor: last,
      more: changes.length === limit,
    },
    meta: { requestId, cursor: changes.length === limit ? String(last) : null },
  });
}

export async function handleCheck(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await tenantLib(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const b = (await request.json().catch(() => null)) as { checksums?: unknown } | null;
  const sums = Array.isArray(b?.checksums) ? (b!.checksums as unknown[]).filter((x): x is string => typeof x === "string" && /^[0-9a-f]{40}$/.test(x)).slice(0, 1000) : [];
  if (sums.length === 0) return successResponse({ found: {} }, requestId);
  const rows = await indexScope(env, ctx).select<{ id: string; checksum_sha1: string; trashed_at: number | null }>(
    "photos_asset",
    { library_id: lib, checksum_sha1: { in: sums } },
    { columns: ["id", "checksum_sha1", "trashed_at"] },
  );
  return successResponse({ found: Object.fromEntries(rows.map((r) => [r.checksum_sha1, { assetId: r.id, trashed: r.trashed_at !== null }])) }, requestId);
}

export async function handleCursors(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  const s = indexScope(env, ctx);
  const url = new URL(request.url);
  if (request.method === "GET" || request.method === "DELETE") {
    const device = url.searchParams.get("device") ?? "";
    if (!DEVICE_RE.test(device)) return errorResponse("validation_failed", "device is required", 400, requestId);
    if (request.method === "DELETE") {
      await s.delete("photos_device_cursor", { user_id: actorId, device_id: device });
      return successResponse({ device, reset: true }, requestId);
    }
    const rows = await s.select<{ stream_type: string; cursor: number }>("photos_device_cursor", { user_id: actorId, device_id: device }, { columns: ["stream_type", "cursor"] });
    return successResponse(Object.fromEntries(rows.map((r) => [r.stream_type, r.cursor])), requestId);
  }
  if (request.method === "PUT") {
    const b = (await request.json().catch(() => null)) as { device?: unknown; cursors?: unknown } | null;
    const device = typeof b?.device === "string" ? b.device : "";
    const cursors = (b?.cursors ?? {}) as Record<string, unknown>;
    if (!DEVICE_RE.test(device)) return errorResponse("validation_failed", "device is required", 400, requestId);
    const entries = Object.entries(cursors).filter(([k, v]) => STREAM_RE.test(k) && Number.isInteger(v) && (v as number) >= 0).slice(0, 50);
    const now = Date.now();
    const stmts: D1PreparedStatement[] = [];
    for (const [streamType, cursor] of entries) {
      const has = await s.first("photos_device_cursor", { user_id: actorId, device_id: device, stream_type: streamType });
      stmts.push(
        has
          ? s.updateStatement("photos_device_cursor", { user_id: actorId, device_id: device, stream_type: streamType }, { cursor: cursor as number, acked_at: now })
          : s.insertStatement("photos_device_cursor", { user_id: actorId, device_id: device, stream_type: streamType, cursor: cursor as number, acked_at: now }),
      );
    }
    if (stmts.length) await s.atomically(stmts);
    return successResponse({ device, saved: entries.length }, requestId);
  }
  return errorResponse("unsupported", "Method not allowed", 405, requestId);
}

/** GET …/libraries/{lib}/assets:view?ids=a,b: the feed's asset view for given ids (up to 100). */
export async function handleView(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await tenantLib(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const ids = (new URL(request.url).searchParams.get("ids") ?? "").split(",").filter((x) => /^ast_[0-9A-HJKMNP-TV-Z]{26}$/.test(x)).slice(0, 100);
  const s = indexScope(env, ctx);
  const rows = ids.length ? await s.select<AssetRow>("photos_asset", { library_id: lib, id: { in: ids } }) : [];
  const media = await mediaOf(s, rows.map((r) => r.id));
  return successResponse({ assets: Object.fromEntries(rows.map((r) => [r.id, feedAsset(r, media.get(r.id))])) }, requestId);
}
