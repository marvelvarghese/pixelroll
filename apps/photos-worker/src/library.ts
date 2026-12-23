import { isRawType, isVideoType, typeOf } from "@saas/media";
import { bucketOf, controlScope, createTenant, indexScope, newId, replicaChecksumKind, resolveTenant, type IndexScope, type TenantContext } from "@saas/photos-db";
import type { PhotoAsset, PhotoAssetDetail, PhotosLibrary, PhotosTenant, TimelineBucket } from "@saas/contracts/photos";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { iconResponse } from "./icons.js";
import { startPipeline } from "./jobs.js";
import { joinLivePhoto } from "./live.js";
import { originalKey } from "./original-key.js";
import { mediaOf, type MediaRow } from "./media.js";
import { PIPELINE } from "./pipeline.js";
import { serve, type Served } from "./serve.js";
import { StorageCallError, storeOriginal } from "./storage-client.js";
import { filenameOf, readUpload } from "./upload.js";

// The native photos API (design §2.1, PX-16): the workspace's tenant and its
// library, uploads, the timeline (month buckets, then a bucket's assets) and
// an asset's thumbnail, preview and original, read from the user's storage.

export const TENANTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tenants$/;
export const TENANT_CURRENT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tenants\/current$/;
export const ASSETS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/assets$/;
export const BUCKETS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/buckets$/;
export const BUCKET_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/buckets\/(\d{4}-\d{2})$/;
export const ASSET_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26})(?:\/(thumbnail|preview|original|playback|motion))?$/;

const CURSOR_RE = /^(-?\d+)\.(ast_[0-9A-HJKMNP-TV-Z]{26})$/;

const PAGE = 200;

interface LibraryRow { id: string; name: string; policy_id: string | null; home_connection_id: string | null; created_at: number }
interface AssetRow {
  id: string; library_id: string; owner_id: string; kind: PhotoAsset["kind"]; mime: string; size_bytes: number; original_name: string | null;
  taken_at: number; width: number | null; height: number | null; duration_ms: number | null; favourite: number; archived: number;
  trashed_at: number | null; replica_state: PhotoAsset["replicaState"]; pipeline_state: string; visibility: string; tz: string | null; exif: string | null;
  geo_lat: number | null; geo_lon: number | null; created_at: number; checksum_sha1: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

function libraryWire(ctx: TenantContext, r: LibraryRow): PhotosLibrary {
  return { id: r.id, tenantId: ctx.tenantId, name: r.name, policyId: r.policy_id, homeConnectionId: r.home_connection_id, createdAt: iso(r.created_at) };
}

export function assetWire(r: AssetRow, copies: { verified: number; wanted: number }, media?: MediaRow): PhotoAsset {
  return {
    id: r.id, libraryId: r.library_id, ownerId: r.owner_id, kind: r.kind, mime: r.mime, sizeBytes: r.size_bytes, originalName: r.original_name,
    takenAt: iso(r.taken_at), width: r.width, height: r.height, durationMs: r.duration_ms, favourite: r.favourite === 1, archived: r.archived === 1,
    trashedAt: r.trashed_at ? iso(r.trashed_at) : null, replicaState: r.replica_state, copies, createdAt: iso(r.created_at),
    thumbnail: r.pipeline_state === "failed" ? "icon" : r.pipeline_state === "done" ? (media?.still ?? "ready") : "pending",
    playback: isVideoType(r.mime) ? (media?.playback ?? "original") : null,
    motion: Boolean(media?.motion_asset_id || media?.motion_length),
  };
}

function detailWire(r: AssetRow, media: MediaRow | undefined): PhotoAssetDetail["details"] {
  const { gps, dateTimeOriginal, offsetTimeOriginal, ...exif } = (r.exif ? JSON.parse(r.exif) : {}) as Record<string, unknown> & { gps?: { alt?: number }; dateTimeOriginal?: string; offsetTimeOriginal?: string };
  return {
    ...exif,
    localTime: dateTimeOriginal ?? null,
    timeZone: r.tz ?? offsetTimeOriginal ?? null,
    place: r.geo_lat !== null && r.geo_lon !== null ? { lat: r.geo_lat, lon: r.geo_lon, altitude: gps?.alt ?? null } : null,
    motionAssetId: media?.motion_asset_id ?? null,
    iconReason: media?.still === "icon" ? media.reason : null,
  };
}

async function tenantView(env: Env, ctx: TenantContext): Promise<{ tenant: PhotosTenant; libraries: PhotosLibrary[] }> {
  const libs = await controlScope(env, ctx).select<LibraryRow>("photos_library", {}, { orderBy: [["created_at", "asc"]] });
  return {
    tenant: { id: ctx.tenantId, orgId: ctx.orgId, projectId: "default", createdAt: iso(Date.now()) },
    libraries: libs.map((l) => libraryWire(ctx, l)),
  };
}

/** POST …/photos/tenants: sets up photos for the workspace (idempotent). */
export async function handleEnsureTenant(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  let ctx = await resolveTenant(env, org, actorId);
  let created = false;
  if (!ctx) {
    const now = Date.now();
    ctx = await createTenant(env, { id: newId("ten", now), orgId: org, projectId: "default", actorId, now });
    const lib = newId("lib", now);
    const c = controlScope(env, ctx);
    await c.atomically([
      c.insertStatement("photos_library", { id: lib, name: "Photos", created_at: now }),
      c.insertStatement("photos_library_member", { library_id: lib, user_id: actorId, role: "owner" }),
    ]);
    created = true;
  }
  return successResponse(await tenantView(env, ctx), requestId, created ? 201 : 200);
}

export async function handleCurrentTenant(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  return successResponse(await tenantView(env, ctx), requestId);
}

async function sha(algo: "SHA-1" | "SHA-256", b: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest(algo, new Uint8Array(b));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function withTenantLibrary(env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<TenantContext | Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  const l = await controlScope(env, ctx).first("photos_library", { id: lib });
  return l ? ctx : errorResponse("not_found", "No such library", 404, requestId);
}

async function copiesOf(s: IndexScope, assetIds: string[]): Promise<Map<string, { verified: number; wanted: number }>> {
  const out = new Map(assetIds.map((id) => [id, { verified: 0, wanted: 0 }]));
  if (assetIds.length === 0) return out;
  const reps = await s.select<{ asset_id: string; state: string }>(
    "photos_replica",
    { asset_id: { in: assetIds }, state: { not: "trashed" } },
    { columns: ["asset_id", "state"] },
  );
  for (const r of reps) {
    const c = out.get(r.asset_id)!;
    c.wanted++;
    if (r.state === "ok") c.verified++;
  }
  return out;
}

/** An asset as the API shows it. */
async function assetView(s: IndexScope, r: AssetRow): Promise<PhotoAsset> {
  const [copies, media] = await Promise.all([copiesOf(s, [r.id]), mediaOf(s, [r.id])]);
  return assetWire(r, copies.get(r.id)!, media.get(r.id));
}

/** The video a phone uploaded just before its still, named by the client: ours, in this library, by the same person. */
async function liveVideo(s: IndexScope, id: string, libraryId: string, actorId: string) {
  if (!/^ast_[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return null;
  const v = await s.first<AssetRow>("photos_asset", { id, library_id: libraryId, owner_id: actorId, trashed_at: null });
  return v && isVideoType(v.mime) ? v : null;
}

/** POST …/libraries/{lib}/assets: the body is the file. */
export async function handleUpload(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await withTenantLibrary(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const declared = request.headers.get("content-type") ?? "";
  const name = filenameOf(request.headers);
  const mime = typeOf(declared, name);
  if (!mime) return errorResponse("unsupported_media_type", `Unsupported type ${declared.split(";")[0]!.slice(0, 100) || "(none)"}`, 415, requestId);
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  const takenHeader = Date.parse(request.headers.get("x-pixelroll-taken-at") ?? "");
  const deviceId = (request.headers.get("x-pixelroll-device-id") ?? "").slice(0, 128) || null;
  const deviceAssetId = (request.headers.get("x-pixelroll-device-asset-id") ?? "").slice(0, 256) || null;
  const favourite = request.headers.get("x-pixelroll-favourite") === "true" ? 1 : 0;
  const now = Date.now();
  const takenAt = Number.isFinite(takenHeader) ? takenHeader : now;
  const [sha1, sha256] = await Promise.all([sha("SHA-1", bytes), sha("SHA-256", bytes)]);

  const s = indexScope(env, ctx);
  const duplicate = async (): Promise<Response | null> => {
    const dup = await s.first<AssetRow>("photos_asset", { library_id: lib, checksum_sha1: sha1 });
    return dup && successResponse({ asset: await assetView(s, dup), duplicate: true }, requestId, 200);
  };
  const known = await duplicate();
  if (known) return known;
  const live = request.headers.get("x-pixelroll-live-video");
  const clip = live && !isVideoType(mime) ? await liveVideo(s, live, lib, actorId) : null;
  if (live && !clip) return errorResponse("validation_failed", "x-pixelroll-live-video: a video of yours in this library", 400, requestId);

  const assetId = newId("ast", now);
  const key = originalKey(assetId, takenAt, mime);
  let stored;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, assetId, key, bytes, mime, requestId);
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, err.code === "no_connections" ? "Add a storage connection before uploading" : "Storage did not take the file", err.status, requestId);
    throw err;
  }
  if (stored.copies.length === 0) return errorResponse("under_replicated", "No copy could be written", 502, requestId);
  const verified = stored.copies.length;
  const state = verified >= stored.wanted ? "ok" : verified === 1 ? "last_copy" : "under";
  const kind = isVideoType(mime) ? "video" : isRawType(mime) ? "raw" : "image";
  const stmts = [
    s.insertStatement("photos_asset", {
      id: assetId, library_id: lib, owner_id: actorId, checksum_sha1: sha1, kind, mime, size_bytes: bytes.byteLength, original_name: name,
      taken_at: takenAt, replica_state: state, pipeline_state: "pending", created_at: now, updated_at: now,
      device_id: deviceId, device_asset_id: deviceAssetId, favourite,
    }),
    s.insertStatement("photos_job", { asset_id: assetId, kind: PIPELINE, library_id: lib, state: "pending", updated_at: now }),
    ...stored.copies.map((c) =>
      s.insertStatement("photos_replica", {
        id: newId("rep", now), asset_id: assetId, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum,
        checksum_kind: replicaChecksumKind(c.checksumKind), sha256, size_bytes: c.sizeBytes, state: "ok", verified_at: now, created_at: now,
      }),
    ),
    s.bucketDelta(lib, bucketOf(takenAt), 1),
    s.insertStatement("photos_change", { id: newId("chg", now), library_id: lib, entity: "asset", entity_id: assetId, op: "upsert", at: now }),
  ];
  try {
    await s.atomically(stmts);
  } catch (err) {
    // The same file twice at once: the other request got there first.
    const other = await duplicate();
    if (other) return other;
    throw err;
  }
  if (clip) await joinLivePhoto(s, { id: assetId, library_id: lib, owner_id: actorId, kind, mime, taken_at: takenAt }, clip, now);
  await startPipeline(env, ctx.tenantId, assetId);
  const row = (await s.first<AssetRow>("photos_asset", { id: assetId }))!;
  const media = (await mediaOf(s, [assetId])).get(assetId);
  return successResponse({ asset: assetWire(row, { verified, wanted: stored.wanted }, media), duplicate: false, failed: stored.failed }, requestId, 201);
}

export async function handleBuckets(env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await withTenantLibrary(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const rows = await indexScope(env, ctx).select<{ bucket: string; n: number }>("photos_bucket_count", { library_id: lib, n: { gt: 0 } }, { orderBy: [["bucket", "desc"]], limit: 1000 });
  const data: TimelineBucket[] = rows.map((r) => ({ bucket: r.bucket, count: r.n }));
  return successResponse(data, requestId);
}

/** GET …/buckets/{YYYY-MM}?cursor=<takenAt>.<assetId>: newest first, 200 a page. */
export async function handleBucket(request: Request, env: Env, org: string, lib: string, bucket: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await withTenantLibrary(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const [y, m] = bucket.split("-").map(Number) as [number, number];
  if (m < 1 || m > 12) return errorResponse("validation_failed", "Bad bucket", 400, requestId);
  const start = Date.UTC(y, m - 1, 1);
  const end = Date.UTC(y, m, 1);
  const given = new URL(request.url).searchParams.get("cursor");
  const at = given === null ? null : CURSOR_RE.exec(given);
  if (given !== null && !at) return errorResponse("validation_failed", "cursor: from the page before", 400, requestId);
  const s = indexScope(env, ctx);
  const rows = await s.select<AssetRow>(
    "photos_asset",
    { library_id: lib, trashed_at: null, visibility: "timeline", taken_at: { gte: start, lt: end } },
    { orderBy: [["taken_at", "desc"], ["id", "desc"]], limit: PAGE, ...(at ? { past: { columns: ["taken_at", "id"], values: [Number(at[1]), at[2]!], going: "down" as const } } : {}) },
  );
  const ids = rows.map((r) => r.id);
  const [copies, media] = await Promise.all([copiesOf(s, ids), mediaOf(s, ids)]);
  const last = rows.length === PAGE ? rows[rows.length - 1]! : null;
  return Response.json({ data: rows.map((r) => assetWire(r, copies.get(r.id)!, media.get(r.id))), meta: { requestId, cursor: last && `${last.taken_at}.${last.id}` } });
}

/** The file behind one of an asset's parts; a string says why there is none. */
async function partOf(s: IndexScope, row: AssetRow, media: MediaRow | undefined, part: string): Promise<Served | "icon" | "not_ready" | "not_found"> {
  const at = async (where: Record<string, string>) => (await s.select<{ connection_id: string; path: string }>("photos_replica", { ...where, state: "ok" }, { columns: ["connection_id", "path"] })).map((r) => ({ connectionId: r.connection_id, path: r.path }));
  const original = async (r: AssetRow): Promise<Served> => ({ replicas: await at({ asset_id: r.id }), type: r.mime, size: r.size_bytes, filename: r.original_name });
  const made = async (id: string, kind: string): Promise<Served | null> => {
    const d = await s.first<{ id: string; mime: string; size_bytes: number }>("photos_derivative", { asset_id: id, kind });
    return d && { replicas: await at({ derivative_id: d.id }), type: d.mime, size: d.size_bytes };
  };
  if (part === "original") return original(row);
  if (part === "playback") return isVideoType(row.mime) ? ((await made(row.id, "video_preview")) ?? original(row)) : "not_found";
  if (part === "motion") {
    if (media?.motion_asset_id) {
      const clip = await s.first<AssetRow>("photos_asset", { id: media.motion_asset_id });
      return clip ? ((await made(clip.id, "video_preview")) ?? original(clip)) : "not_found";
    }
    if (!media?.motion_length) return "not_found";
    return { replicas: await at({ asset_id: row.id }), type: "video/mp4", size: media.motion_length, offset: media.motion_offset! };
  }
  const still = await made(row.id, part === "thumbnail" ? "thumb" : "preview");
  return still ?? (media?.still === "icon" || row.pipeline_state === "failed" ? "icon" : "not_ready");
}

export async function handleAsset(request: Request, env: Env, org: string, assetId: string, part: string | undefined, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  const s = indexScope(env, ctx);
  const row = await s.first<AssetRow>("photos_asset", { id: assetId });
  if (!row) return errorResponse("not_found", "No such asset", 404, requestId);
  const media = (await mediaOf(s, [assetId])).get(assetId);
  if (!part) {
    const data: PhotoAssetDetail = { ...assetWire(row, (await copiesOf(s, [assetId])).get(assetId)!, media), details: detailWire(row, media) };
    return successResponse(data, requestId);
  }
  const file = await partOf(s, row, media, part);
  if (file === "icon") return iconResponse(isVideoType(row.mime) ? "video" : "photo");
  if (file === "not_ready") return errorResponse("not_ready", "The thumbnail is still being made", 404, requestId);
  if (file === "not_found") return errorResponse("not_found", part === "motion" ? "Not a live photo" : "Not a video", 404, requestId);
  return serve(request, env, ctx.tenantId, file, requestId);
}
