import type { LibraryMember, PhotoAssetDetail, PhotosSetup, TimelineBucket } from "@saas/contracts/photos";
import { isVideoType } from "@saas/media";
import { agreed, complianceDays, encryptedOf, AssetQuery, controlScope, createTenant, ensureLibrary, leaveLibrary, newId, readableAssets, resolveTenant, viewerOf, type CompliancePolicy, type IndexScope, type TenantContext } from "@saas/photos-db";
import { isMember } from "./access.js";
import { assetViews, detailOf, partOf, type AssetPart, type AssetRow } from "./assets.js";
import { access } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { iconResponse } from "./icons.js";
import { mediaOf } from "./media.js";
import { badCursor, bodyOf, cursorAfter, iso, open, openLibrary, pageResponse, readCursor } from "./open.js";
import { serve } from "./serve.js";
import { wakeKeeper } from "./storage-client.js";
import { storeAsset } from "./store-asset.js";
import { createLibrary, mayEncrypt } from "./encryption.js";

// The native photos API (design §2.1, PX-16): the workspace's tenant, a
// person's libraries and who else is in them, uploads, a library's month
// buckets, and an asset with its files, read from the user's storage.

const LIBRARY = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/libraries\\/(lib_[0-9A-HJKMNP-TV-Z]{26})";
export const TENANTS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tenants$/;
export const TENANT_CURRENT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/tenants\/current$/;
export const ASSETS_RE = new RegExp(`^${LIBRARY}\\/assets$`);
export const BUCKETS_RE = new RegExp(`^${LIBRARY}\\/buckets$`);
export const BUCKET_RE = new RegExp(`^${LIBRARY}\\/buckets\\/(\\d{4}-(?:0[1-9]|1[0-2]))$`);
export const LIBRARY_RE = new RegExp(`^${LIBRARY}$`);
export const LIBRARY_MEMBERS_RE = new RegExp(`^${LIBRARY}\\/members$`);
export const LIBRARY_MEMBER_RE = new RegExp(`^${LIBRARY}\\/members\\/([a-z]{2,4}_[0-9A-Za-z_-]{1,64})$`);
export const ASSET_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26})(?:\/(thumbnail|preview|full|original|playback|motion))?$/;

const PAGE = 200;

interface LibraryRow {
  id: string;
  name: string;
  policy_id: string | null;
  home_connection_id: string | null;
  created_at: number;
}

/** The tenant, and the libraries this person is a member of: at least their own, made on their first visit. */
async function tenantView(env: Env, ctx: TenantContext): Promise<PhotosSetup> {
  const now = Date.now();
  let viewer = await viewerOf(env, ctx);
  if (viewer.libraries.size === 0) {
    await ensureLibrary(env, ctx, { id: newId("lib", now), name: "Photos", now });
    viewer = await viewerOf(env, ctx);
  }
  const libs = await controlScope(env, ctx).select<LibraryRow>("photos_library", { id: { in: [...viewer.libraries.keys()] } }, { orderBy: [["created_at", "asc"]] });
  const encrypted = await encryptedOf(env, ctx, libs.map((l) => l.id));
  // Their own first: the one an upload goes to when nobody says otherwise.
  const mine = (l: LibraryRow) => (viewer.libraries.get(l.id) === "owner" ? 0 : 1);
  return {
    tenant: { id: ctx.tenantId, orgId: ctx.orgId, projectId: "default", createdAt: iso(now) },
    libraries: libs.sort((a, b) => mine(a) - mine(b)).map((l) => ({ id: l.id, tenantId: ctx.tenantId, name: l.name, policyId: l.policy_id, homeConnectionId: l.home_connection_id, role: viewer.libraries.get(l.id)!, encryption: encrypted.has(l.id) ? { keyId: encrypted.get(l.id)! } : null, createdAt: iso(l.created_at) })),
    encryptedLibraries: mayEncrypt(env),
  };
}

/** POST …/photos/tenants: sets up photos for the workspace, and for this person in it (idempotent). */
export async function handleEnsureTenant(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const now = Date.now();
  const had = await resolveTenant(env, org, actorId);
  const ctx = had ?? (await createTenant(env, { id: newId("ten", now), orgId: org, projectId: "default", actorId, now }));
  return successResponse(await tenantView(env, ctx), requestId, had ? 200 : 201);
}

export async function handleCurrentTenant(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const ctx = await resolveTenant(env, org, actorId);
  if (!ctx) return errorResponse("tenant_not_found", "Photos is not set up for this workspace", 404, requestId);
  return successResponse(await tenantView(env, ctx), requestId);
}

/** The policy a library comes under with this change (null: the workspace's default), if it locks so that nobody can take it back and the library did not follow it before. */
async function comesUnderCompliance(env: Env, ctx: TenantContext, libraryId: string, policyId: string | null): Promise<CompliancePolicy[]> {
  const c = controlScope(env, ctx);
  const [setting, library] = await Promise.all([c.first<{ default_policy_id: string | null }>("storage_setting"), c.first<{ policy_id: string | null }>("photos_library", { id: libraryId }, { columns: ["policy_id"] })]);
  const usual = setting?.default_policy_id ?? null;
  const next = policyId ?? usual;
  if (next === null || next === (library?.policy_id ?? usual)) return [];
  const row = await c.first<{ id: string; name: string; version: number; rules: string }>("storage_policy", { id: next }, { columns: ["id", "name", "version", "rules"] });
  const days = row && complianceDays(row.rules);
  return row && days ? [{ id: row.id, name: row.name, version: row.version, days }] : [];
}

/**
 * PATCH …/libraries/{lib} {name?, policyId?, acceptCompliance?, acceptedPolicies?}: by its owner. Which of the
 * workspace's storage policies its photos follow; null for the workspace's
 * default. Photos already in it are looked at again. The library's owner need not
 * be somebody who runs the storage, so they are asked themselves when they choose
 * a policy that locks its photos for good. They are not when a library of theirs
 * is new and follows the workspace's default: that was agreed to by whoever made
 * it the default.
 */
export async function handleLibrary(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  if (o.viewer.libraries.get(lib) !== "owner") return errorResponse("library_forbidden", "Only the library's owner can change it", 403, requestId);
  const b = await bodyOf(request);
  const c = controlScope(env, o.ctx);
  const patch: Record<string, string | null> = {};
  if (b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (!name || name.length > 200) return errorResponse("validation_failed", "name: 1 to 200 characters", 400, requestId);
    patch.name = name;
  }
  if (b.policyId !== undefined) {
    if (b.policyId !== null && !(typeof b.policyId === "string" && (await c.first("storage_policy", { id: b.policyId })))) return errorResponse("validation_failed", "policyId: a storage policy of this workspace, or null", 400, requestId);
    patch.policy_id = b.policyId as string | null;
    const policies = await comesUnderCompliance(env, o.ctx, lib, patch.policy_id);
    const said = agreed(b, policies);
    if (said === "changed") return errorResponse("conflict", "What this policy locks was changed meanwhile; look at it again", 409, requestId, { policies });
    if (said === "ask") {
      return errorResponse("confirmation_required", "This policy locks photos so that nobody can delete them before their days are over, and the storage has to be paid for until then. Send acceptCompliance: true if that is what you want", 409, requestId, { policies });
    }
  }
  if (Object.keys(patch).length === 0) return errorResponse("validation_failed", "nothing to change", 400, requestId);
  await c.update("photos_library", { id: lib }, patch);
  if (patch.policy_id !== undefined) await wakeKeeper(env.STORAGE_HUB_WORKER, o.ctx.tenantId, requestId, "policy_changed");
  return successResponse((await tenantView(env, o.ctx)).libraries.find((l) => l.id === lib)!, requestId);
}

/** POST …/photos/libraries {name, encryption?} */
export async function handleLibraries(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const made = await createLibrary(request, env, org, actorId, requestId);
  return made instanceof Response ? made : successResponse((await tenantView(env, made.ctx)).libraries.find((l) => l.id === made.id)!, requestId, 201);
}

/** GET …/libraries/{lib}/members: everyone who sees all of it. */
export async function handleLibraryMembers(env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const rows = await controlScope(env, o.ctx).select<{ user_id: string; role: LibraryMember["role"] }>("photos_library_member", { library_id: lib }, { orderBy: [["role", "asc"], ["user_id", "asc"]] });
  return successResponse(rows.map((r): LibraryMember => ({ userId: r.user_id, role: r.role })), requestId);
}

/** PUT …/libraries/{lib}/members/{usr} {role: editor | viewer}; DELETE, by its owner or the person leaving. */
export async function handleLibraryMember(request: Request, env: Env, org: string, lib: string, userId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const owner = o.viewer.libraries.get(lib) === "owner";
  const c = controlScope(env, o.ctx);
  if (!owner && !(request.method === "DELETE" && userId === actorId)) return errorResponse("library_forbidden", "Only the library's owner can change who is in it", 403, requestId);
  const now = await c.first<{ role: string }>("photos_library_member", { library_id: lib, user_id: userId });
  if (now?.role === "owner") return errorResponse("validation_failed", "A library keeps its owner", 400, requestId);
  if (request.method === "DELETE") {
    const at = Date.now();
    const own = newId("lib", at);
    await leaveLibrary(env, o.ctx, { libraryId: lib, userId, id: own, name: "Photos", now: at });
    const given = await c.first("photos_library_member", { library_id: own, user_id: userId });
    await o.s.atomically([access(o.s, userId, "library", lib, "delete", at), ...(given ? [access(o.s, userId, "library", own, "upsert", at)] : [])]);
    return successResponse({ userId, removed: true }, requestId);
  }
  const { role } = await bodyOf(request);
  if (role !== "editor" && role !== "viewer") return errorResponse("validation_failed", "role: editor or viewer", 400, requestId);
  if (!(await isMember(env.MEMBERSHIP_WORKER, userId, org, requestId))) return errorResponse("not_found", "No such person in this workspace", 404, requestId);
  await c.atomically([c.upsertStatement("photos_library_member", ["library_id", "user_id"], { library_id: lib, user_id: userId, role })]);
  await o.s.atomically([access(o.s, userId, "library", lib, "upsert", Date.now())]);
  return successResponse({ userId, role } satisfies LibraryMember, requestId);
}

/** POST …/libraries/{lib}/assets: the body is the file. */
export async function handleUpload(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId, "write");
  if (o instanceof Response) return o;
  const stored = await storeAsset(request, env, o.ctx, o.s, lib, actorId, requestId);
  return stored instanceof Response ? stored : successResponse(stored, requestId, stored.duplicate ? 200 : 201);
}

export async function handleBuckets(env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const rows = await o.s.select<{ bucket: string; n: number }>("photos_bucket_count", { library_id: lib, n: { gt: 0 } }, { orderBy: [["bucket", "desc"]], limit: 1000 });
  const data: TimelineBucket[] = rows.map((r) => ({ bucket: r.bucket, count: r.n }));
  return successResponse(data, requestId);
}

/** A month in UTC, from its name. */
export function monthRange(bucket: string): { takenFrom: number; takenBefore: number } {
  const [y, m] = bucket.split("-").map(Number) as [number, number];
  return { takenFrom: Date.UTC(y, m - 1, 1), takenBefore: Date.UTC(y, m, 1) };
}

/** GET …/buckets/{YYYY-MM}?cursor=<takenAt>.<assetId>: newest first, 200 a page. */
export async function handleBucket(request: Request, env: Env, org: string, lib: string, bucket: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openLibrary(env, org, lib, actorId, requestId);
  if (o instanceof Response) return o;
  const after = readCursor(new URL(request.url).searchParams.get("cursor"));
  if (after === "bad") return badCursor(requestId);
  const rows = await new AssetQuery(env, o.ctx).page<AssetRow>({ userId: actorId, libraryIds: [lib], visibility: "timeline", ...monthRange(bucket) }, { order: "desc", limit: PAGE, after });
  return pageResponse(await assetViews(o.s, rows), cursorAfter(rows, PAGE), requestId);
}

/** GET …/assets/{ast} and its files, for anyone who may see it (`library-access.ts` in photos-db). */
export async function handleAsset(request: Request, env: Env, org: string, assetId: string, part: string | undefined, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const [row] = await readableAssets<AssetRow>(env, o.ctx, o.viewer, [assetId]);
  if (!row) return errorResponse("asset_not_found", "No such asset", 404, requestId);
  if (part) return assetFile(request, env, o.ctx, o.s, row, part as AssetPart, requestId, false, row.owner_id === o.viewer.userId || o.viewer.libraries.has(row.library_id));
  const media = (await mediaOf(o.s, [assetId])).get(assetId);
  const data: PhotoAssetDetail = { ...(await assetViews(o.s, [row], o.viewer))[0]!, details: await detailOf(o.s, row, media, o.viewer) };
  return successResponse(data, requestId);
}

/** One of an asset's files, for a caller who has checked that it may be seen. */
export async function assetFile(request: Request, env: Env, ctx: TenantContext, s: IndexScope, row: AssetRow, part: AssetPart, requestId: string, madeOnly = false, theirs = false): Promise<Response> {
  const media = (await mediaOf(s, [row.id])).get(row.id);
  const file = await partOf(s, row, media, part, madeOnly, theirs);
  if (file === "icon") return iconResponse(isVideoType(row.mime) ? "video" : "photo");
  if (file === "not_ready") return errorResponse("not_ready", "The thumbnail is still being made", 404, requestId);
  if (file === "not_found") return errorResponse("not_found", part === "motion" ? "Not a live photo" : "Not a video", 404, requestId);
  return serve(request, env, ctx.tenantId, file, requestId);
}
