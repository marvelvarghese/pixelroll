import { bucketOf, controlScope, createTenant, indexScope, newId, resolveTenant, type TenantContext } from "@saas/photos-db";
import type { PhotoAsset, PhotosLibrary, PhotosTenant, TimelineBucket } from "@saas/contracts/photos";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { readFirst, StorageCallError, storeOriginal } from "./storage-client.js";

// The native photos API (design §2.1, PX-16): the workspace's tenant and its
// library, uploads, the timeline (month buckets, then a bucket's assets) and
// an asset's thumbnail, preview and original, read from the user's storage.

export const TENANTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tenants$/;
export const TENANT_CURRENT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tenants\/current$/;
export const ASSETS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/assets$/;
export const BUCKETS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/buckets$/;
export const BUCKET_RE = /^\/v1\/organizations\/([^/]+)\/photos\/libraries\/(lib_[0-9A-HJKMNP-TV-Z]{26})\/buckets\/(\d{4}-\d{2})$/;
export const ASSET_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26})(?:\/(thumbnail|preview|original))?$/;

const MAX_UPLOAD = 95 * 1024 * 1024;
const PAGE = 200;
const EXT: Record<string, string> = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/heif": ".heif",
  "image/gif": ".gif", "image/avif": ".avif", "image/tiff": ".tif", "video/mp4": ".mp4", "video/quicktime": ".mov",
};

interface LibraryRow { id: string; name: string; policy_id: string | null; home_connection_id: string | null; created_at: number }
interface AssetRow {
  id: string; library_id: string; owner_id: string; kind: PhotoAsset["kind"]; mime: string; size_bytes: number; original_name: string | null;
  taken_at: number; width: number | null; height: number | null; duration_ms: number | null; favourite: number; archived: number;
  trashed_at: number | null; replica_state: PhotoAsset["replicaState"]; created_at: number; checksum_sha1: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

function libraryWire(ctx: TenantContext, r: LibraryRow): PhotosLibrary {
  return { id: r.id, tenantId: ctx.tenantId, name: r.name, policyId: r.policy_id, homeConnectionId: r.home_connection_id, createdAt: iso(r.created_at) };
}

export function assetWire(r: AssetRow, copies: { verified: number; wanted: number }): PhotoAsset {
  return {
    id: r.id, libraryId: r.library_id, ownerId: r.owner_id, kind: r.kind, mime: r.mime, sizeBytes: r.size_bytes, originalName: r.original_name,
    takenAt: iso(r.taken_at), width: r.width, height: r.height, durationMs: r.duration_ms, favourite: r.favourite === 1, archived: r.archived === 1,
    trashedAt: r.trashed_at ? iso(r.trashed_at) : null, replicaState: r.replica_state, copies, createdAt: iso(r.created_at),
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

async function copiesOf(env: Env, ctx: TenantContext, assetIds: string[]): Promise<Map<string, { verified: number; wanted: number }>> {
  const out = new Map(assetIds.map((id) => [id, { verified: 0, wanted: 0 }]));
  if (assetIds.length === 0) return out;
  const reps = await indexScope(env, ctx).select<{ asset_id: string; state: string }>(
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

/** POST …/libraries/{lib}/assets: the body is the file. */
export async function handleUpload(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await withTenantLibrary(env, org, lib, actorId, requestId);
  if (ctx instanceof Response) return ctx;
  const mime = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const ext = EXT[mime];
  if (!ext) return errorResponse("unsupported_media_type", `Unsupported type ${mime || "(none)"}`, 415, requestId);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) return errorResponse("validation_failed", "Empty file", 400, requestId);
  if (bytes.byteLength > MAX_UPLOAD) return errorResponse("payload_too_large", "Files over 95 MB use the large-upload side door", 413, requestId);
  const name = (request.headers.get("x-pixelroll-filename") ?? "").replace(/[^\w.\- ()]/g, "_").slice(0, 200) || null;
  const takenHeader = Date.parse(request.headers.get("x-pixelroll-taken-at") ?? "");
  const deviceId = (request.headers.get("x-pixelroll-device-id") ?? "").slice(0, 128) || null;
  const deviceAssetId = (request.headers.get("x-pixelroll-device-asset-id") ?? "").slice(0, 256) || null;
  const favourite = request.headers.get("x-pixelroll-favourite") === "true" ? 1 : 0;
  const now = Date.now();
  const takenAt = Number.isFinite(takenHeader) ? takenHeader : now;
  const [sha1, sha256] = await Promise.all([sha("SHA-1", bytes), sha("SHA-256", bytes)]);

  const s = indexScope(env, ctx);
  const dup = await s.first<AssetRow>("photos_asset", { library_id: lib, checksum_sha1: sha1 });
  if (dup) {
    const c = await copiesOf(env, ctx, [dup.id]);
    return successResponse({ asset: assetWire(dup, c.get(dup.id)!), duplicate: true }, requestId, 200);
  }

  const assetId = newId("ast", now);
  const d = new Date(takenAt);
  const key = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${assetId}${ext}`;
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
  const kind = mime.startsWith("video/") ? "video" : "image";
  const stmts = [
    s.insertStatement("photos_asset", {
      id: assetId, library_id: lib, owner_id: actorId, checksum_sha1: sha1, kind, mime, size_bytes: bytes.byteLength, original_name: name,
      taken_at: takenAt, replica_state: state, pipeline_state: "pending", created_at: now, updated_at: now,
      device_id: deviceId, device_asset_id: deviceAssetId, favourite,
    }),
    ...stored.copies.map((c) =>
      s.insertStatement("photos_replica", {
        id: newId("rep", now), asset_id: assetId, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum,
        checksum_kind: c.checksumKind, sha256, size_bytes: c.sizeBytes, state: "ok", verified_at: now, created_at: now,
      }),
    ),
    s.bucketDelta(lib, bucketOf(takenAt), 1),
    s.insertStatement("photos_change", { id: newId("chg", now), library_id: lib, entity: "asset", entity_id: assetId, op: "upsert", at: now }),
  ];
  await s.atomically(stmts);
  if (env.ASSET_PIPELINE) await env.ASSET_PIPELINE.create({ id: assetId, params: { tenantId: ctx.tenantId, assetId } }).catch(() => undefined);
  const row = (await s.first<AssetRow>("photos_asset", { id: assetId }))!;
  return successResponse({ asset: assetWire(row, { verified, wanted: stored.wanted }), duplicate: false, failed: stored.failed }, requestId, 201);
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
  const cursor = new URL(request.url).searchParams.get("cursor");
  const before = cursor && /^\d+$/.test(cursor) ? Number(cursor) : end;
  const rows = await indexScope(env, ctx).select<AssetRow>(
    "photos_asset",
    { library_id: lib, trashed_at: null, taken_at: { gte: start, lt: Math.min(end, before) } },
    { orderBy: [["taken_at", "desc"], ["id", "desc"]], limit: PAGE },
  );
  const copies = await copiesOf(env, ctx, rows.map((r) => r.id));
  const next = rows.length === PAGE ? String(rows[rows.length - 1]!.taken_at) : null;
  return Response.json({ data: rows.map((r) => assetWire(r, copies.get(r.id)!)), meta: { requestId, cursor: next } });
}

export async function handleAsset(env: Env, org: string, assetId: string, part: string | undefined, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  const s = indexScope(env, ctx);
  const row = await s.first<AssetRow>("photos_asset", { id: assetId });
  if (!row) return errorResponse("not_found", "No such asset", 404, requestId);
  if (!part) return successResponse(assetWire(row, (await copiesOf(env, ctx, [assetId])).get(assetId)!), requestId);

  let replicas: { connection_id: string; path: string }[];
  if (part === "original") {
    replicas = await s.select("photos_replica", { asset_id: assetId, state: "ok" }, { columns: ["connection_id", "path"] });
  } else {
    const drv = await s.first<{ id: string }>("photos_derivative", { asset_id: assetId, kind: part === "thumbnail" ? "thumb" : "preview" });
    if (!drv) return errorResponse("not_ready", "The thumbnail is still being made", 404, requestId);
    replicas = await s.select("photos_replica", { derivative_id: drv.id, state: "ok" }, { columns: ["connection_id", "path"] });
  }
  if (replicas.length === 0) return errorResponse("lost", "No copy is reachable", 404, requestId);
  try {
    const res = await readFirst(env.STORAGE_HUB_WORKER!, ctx.tenantId, replicas.map((r) => ({ connectionId: r.connection_id, path: r.path })), requestId);
    const headers = new Headers({
      "content-type": part === "original" ? row.mime : "image/webp",
      "cache-control": "private, max-age=86400, immutable",
      "x-pixelroll-replica": res.headers.get("x-pixelroll-replica") ?? "",
    });
    if (part === "original" && row.original_name) headers.set("content-disposition", `inline; filename="${row.original_name}"`);
    return new Response(res.body, { headers });
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, "No copy answered", err.status, requestId);
    throw err;
  }
}
