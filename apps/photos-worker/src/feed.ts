import type { PhotoAsset, PhotoTag } from "@saas/contracts/photos";
import { countryName } from "@saas/places";
import { indexScope, readableAssets, resolveTenant } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { assetIdsOf, bodyOf, open, openLibrary, type Opened } from "./open.js";
import { stacksOf } from "./assets.js";
import { tagWire, type TagRow } from "./tags.js";
import { mediaOf, type MediaRow } from "./media.js";
import { pictureEditsOf } from "./picture-edits.js";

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
export const VIEW_ANY_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets:view$/;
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
  /** A motion photo in one file: its video is a part of it. */
  motionInside: boolean;
  createdAt: number;
  updatedAt: number;
}

interface AssetRow {
  id: string; owner_id: string; library_id: string; checksum_sha1: string; kind: string; mime: string; size_bytes: number;
  original_name: string | null; taken_at: number; tz: string | null; width: number | null; height: number | null; duration_ms: number | null;
  exif: string | null; geo_lat: number | null; geo_lon: number | null; favourite: number; visibility: string; trashed_at: number | null;
  device_asset_id: string | null; device_id: string | null; created_at: number; updated_at: number;
}

/** `shown`: how large the picture of an edited photo is. */
export function feedAsset(r: AssetRow, media?: MediaRow, shown?: { width: number | null; height: number | null }): FeedAsset {
  if (shown?.width && shown.height) return { ...feedAsset(r, media), width: shown.width, height: shown.height, motionAssetId: null, motionInside: false };
  return {
    id: r.id, ownerId: r.owner_id, libraryId: r.library_id, checksumSha1: r.checksum_sha1, kind: r.kind, mime: r.mime, sizeBytes: r.size_bytes,
    originalName: r.original_name, takenAt: r.taken_at, tz: r.tz, width: r.width, height: r.height, durationMs: r.duration_ms,
    exif: r.exif ? (JSON.parse(r.exif) as Record<string, unknown>) : null,
    geo: r.geo_lat !== null && r.geo_lon !== null ? { lat: r.geo_lat, lon: r.geo_lon } : null,
    favourite: r.favourite === 1, visibility: r.visibility, trashedAt: r.trashed_at, deviceAssetId: r.device_asset_id, deviceId: r.device_id,
    motionAssetId: media?.motion_asset_id ?? null, motionInside: !media?.motion_asset_id && Boolean(media?.motion_length),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export async function handleChanges(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const after = Number(q.get("after") ?? 0);
  const limit = Math.min(Math.max(Number(q.get("limit") ?? 500), 1), 1000);
  if (!Number.isInteger(after) || after < 0) return errorResponse("validation_failed", "after: a sequence number", 400, requestId);
  const { s } = o;
  const changes = await s.select<{ seq: number; entity: string; entity_id: string; op: string; at: number }>(
    "photos_change",
    { library_id: lib, seq: { gt: after } },
    { columns: ["seq", "entity", "entity_id", "op", "at"], orderBy: [["seq", "asc"]], limit },
  );
  const assetIds = [...new Set(changes.filter((c) => c.entity === "asset").map((c) => c.entity_id))];
  const rows = assetIds.length ? await s.select<AssetRow>("photos_asset", { id: { in: assetIds } }) : [];
  // A photo its owner locked is gone from everyone else's copy of the library.
  const seen = (r: AssetRow) => r.visibility !== "locked" || r.owner_id === actorId;
  const media = await mediaOf(s, assetIds);
  const assets = Object.fromEntries(rows.filter(seen).map((r) => [r.id, feedAsset(r, media.get(r.id))]));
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
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const b = (await request.json().catch(() => null)) as { checksums?: unknown } | null;
  const sums = Array.isArray(b?.checksums) ? (b!.checksums as unknown[]).filter((x): x is string => typeof x === "string" && /^[0-9a-f]{40}$/.test(x)).slice(0, 1000) : [];
  if (sums.length === 0) return successResponse({ found: {} }, requestId);
  const rows = await o.s.select<{ id: string; checksum_sha1: string; trashed_at: number | null; visibility: string; owner_id: string }>(
    "photos_asset",
    { library_id: lib, checksum_sha1: { in: sums } },
    { columns: ["id", "checksum_sha1", "trashed_at", "visibility", "owner_id"] },
  );
  return successResponse({ found: Object.fromEntries(rows.filter((r) => r.visibility !== "locked" || r.owner_id === actorId).map((r) => [r.checksum_sha1, { assetId: r.id, trashed: r.trashed_at !== null }])) }, requestId);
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
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const ids = (new URL(request.url).searchParams.get("ids") ?? "").split(",").filter((x) => /^ast_[0-9A-HJKMNP-TV-Z]{26}$/.test(x)).slice(0, 100);
  const { s } = o;
  const rows = ids.length ? await s.select<AssetRow>("photos_asset", { library_id: lib, id: { in: ids } }) : [];
  const media = await mediaOf(s, rows.map((r) => r.id));
  const edits = await pictureEditsOf(s, rows.map((r) => r.id));
  return successResponse({ assets: Object.fromEntries(rows.filter((r) => r.visibility !== "locked" || r.owner_id === actorId).map((r) => [r.id, feedAsset(r, media.get(r.id), edits.get(r.id)?.picture)])) }, requestId);
}

/** What else there is to say of a photo, to someone looking at it. */
export interface FullAsset extends FeedAsset {
  /** The tags this person gave it. */
  tags: PhotoTag[];
  stack: PhotoAsset["stack"];
  place: { city: string; state: string | null; country: string; countryName: string } | null;
}

/**
 * Photos as this person may see them, each with its stack, its place and their
 * tags. Of someone else's, seen through an album or a partner, it is not said
 * whether it is a favourite, which stack it is in, or which device sent it.
 */
export async function fullViews(o: Opened, rows: AssetRow[]): Promise<FullAsset[]> {
  const { s, viewer } = o;
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];
  const [media, stacks, places, tagged] = await Promise.all([
    mediaOf(s, ids),
    stacksOf(s, ids, viewer.scope),
    s.select<{ asset_id: string; city: string; state: string | null; country: string }>("photos_asset_place", { asset_id: { in: ids } }, { columns: ["asset_id", "city", "state", "country"] }),
    s.select<{ asset_id: string; tag_id: string }>("photos_asset_tag", { asset_id: { in: ids } }, { columns: ["asset_id", "tag_id"] }),
  ]);
  const tags = new Map(tagged.length ? (await s.select<TagRow>("photos_tag", { owner_id: viewer.userId, id: { in: [...new Set(tagged.map((t) => t.tag_id))] } })).map((t) => [t.id, tagWire(t)]) : []);
  const place = new Map(places.map(({ asset_id, ...p }) => [asset_id, { ...p, countryName: countryName(p.country) }]));
  const edits = await pictureEditsOf(s, ids);
  return rows.map((r) => ({
    ...feedAsset(r, media.get(r.id), edits.get(r.id)?.picture),
    place: place.get(r.id) ?? null,
    ...(r.owner_id === viewer.userId || viewer.libraries.has(r.library_id)
      ? { stack: stacks.get(r.id) ?? null, tags: tagged.flatMap((t) => (t.asset_id === r.id && tags.has(t.tag_id) ? [tags.get(t.tag_id)!] : [])) }
      : { stack: null, tags: [], favourite: false, deviceId: null, deviceAssetId: null }),
  }));
}

/** POST …/photos/assets:view {assetIds}: any photos this person may see, also through an album or a partner. Up to 500. */
export async function handleViewAny(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const ids = assetIdsOf((await bodyOf(request)).assetIds);
  if (!ids) return errorResponse("validation_failed", "assetIds: up to 500 asset ids", 400, requestId);
  const rows = await readableAssets<AssetRow>(env, o.ctx, o.viewer, ids);
  return successResponse({ assets: Object.fromEntries((await fullViews(o, rows)).map((a) => [a.id, a])) }, requestId);
}
