import type { SharedLink } from "@saas/contracts/photos";
import { Albums, controlScope, editableAssets, newId, type SharedLinkRow } from "@saas/photos-db";
import type { AssetRow } from "./assets.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { emit } from "./events.js";
import { errorResponse, successResponse } from "./http.js";
import { encryptedAssets } from "./encryption.js";
import { assetIdsOf, bodyOf, inRequest, iso, open } from "./open.js";
import { hashPassword, newKey, sha256Hex } from "./passwords.js";

// Shared links, for the person who makes them (photos-api design §2; PXA-7).
// What a visitor can do with one is in share-visit.ts.
//
//   GET|POST          …/photos/shared-links            {albumId | assetIds, …}
//   GET|PATCH|DELETE  …/photos/shared-links/{shl}
//   POST              …/photos/shared-links/{shl}:renew
//   POST              …/photos/shared-links/{shl}/assets         {assetIds}
//   POST              …/photos/shared-links/{shl}/assets:remove  {assetIds}
//
// Only a link's maker sees it. The key is in the answer that makes it and
// nowhere else, because we keep only its hash; `:renew` gives a new one and
// ends the old.

export const LINKS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/shared-links$/;
export const LINK_RE = /^\/v1\/organizations\/([^/]+)\/photos\/shared-links\/(shl_[0-9A-HJKMNP-TV-Z]{26})$/;
export const LINK_RENEW_RE = /^\/v1\/organizations\/([^/]+)\/photos\/shared-links\/(shl_[0-9A-HJKMNP-TV-Z]{26}):renew$/;
export const LINK_ASSETS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/shared-links\/(shl_[0-9A-HJKMNP-TV-Z]{26})\/assets(:remove)?$/;
const ALBUM_ID_RE = /^alb_[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_LINKS = 500;
/** Photos in a link to single photos. */
const MAX_ASSETS = 500;

export function linkWire(r: SharedLinkRow, assetCount: number | null, now: number, key?: string): SharedLink {
  return {
    id: r.id, kind: r.kind, albumId: r.album_id, assetCount, description: r.description, hasPassword: r.password_hash !== null,
    allowUpload: r.allow_upload === 1, allowDownload: r.allow_download === 1, showMetadata: r.show_metadata === 1, uploads: r.uploads,
    expiresAt: r.expires_at === null ? null : iso(r.expires_at), expired: r.expires_at !== null && r.expires_at <= now, createdAt: iso(r.created_at),
    ...(key ? { key } : {}),
  };
}

/** The photos of links to single photos, by link. */
async function photosOf(c: ReturnType<typeof controlScope>, links: SharedLinkRow[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(links.filter((l) => l.kind === "individual").map((l) => [l.id, []]));
  const ids = [...out.keys()];
  for (let i = 0; i < ids.length; i += 90) {
    const rows = await c.select<{ link_id: string; asset_id: string }>("photos_shared_link_asset", { link_id: { in: ids.slice(i, i + 90) } }, { columns: ["link_id", "asset_id"] });
    for (const r of rows) out.get(r.link_id)!.push(r.asset_id);
  }
  return out;
}

/**
 * A downloaded file says where and when it was taken, and with what, so a link
 * that keeps those back gives no downloads. Asking for both is refused; hiding
 * the details of a link that had downloads ends them, and the answer says so.
 */
function settleDownloads(chosen: Record<string, string | number | null>, was?: SharedLinkRow): string | null {
  const details = (chosen.show_metadata ?? was?.show_metadata ?? 0) === 1;
  if (details) return null;
  if (chosen.allow_download === 1) return "allowDownload needs showMetadata: a file that is downloaded says where and when it was taken";
  chosen.allow_download = 0;
  return null;
}

/** The choices a link has, checked; a string says what is wrong with them. */
async function choices(b: Record<string, unknown>, now: number): Promise<Record<string, string | number | null> | string> {
  const out: Record<string, string | number | null> = {};
  for (const [field, column] of [["allowUpload", "allow_upload"], ["allowDownload", "allow_download"], ["showMetadata", "show_metadata"]] as const) {
    if (b[field] === undefined) continue;
    if (typeof b[field] !== "boolean") return `${field}: true or false`;
    out[column] = b[field] ? 1 : 0;
  }
  if (b.description !== undefined) {
    if (b.description !== null && (typeof b.description !== "string" || b.description.length > 1000)) return "description: up to 1,000 characters, or null";
    out.description = (b.description as string | null)?.trim() || null;
  }
  if (b.expiresAt !== undefined) {
    const at = b.expiresAt === null ? null : typeof b.expiresAt === "string" ? Date.parse(b.expiresAt) : NaN;
    if (at !== null && !(at > now)) return "expiresAt: a time to come, or null for never";
    out.expires_at = at;
  }
  if (b.password !== undefined) {
    if (b.password !== null && (typeof b.password !== "string" || b.password.length < 4 || b.password.length > 200)) return "password: 4 to 200 characters, or null for none";
    out.password_hash = b.password === null ? null : await hashPassword(b.password as string);
    Object.assign(out, { misses: 0, refuse_until: null });
  }
  return out;
}

export async function handleLinks(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const c = controlScope(env, o.ctx);
  const now = Date.now();
  if (request.method === "GET") {
    const q = new URL(request.url).searchParams;
    const album = q.get("album");
    if (album !== null && !ALBUM_ID_RE.test(album)) return errorResponse("validation_failed", "album: an album id", 400, requestId);
    const rows = await c.select<SharedLinkRow>("photos_shared_link", { owner_id: actorId, ...(album ? { album_id: album } : {}) }, { orderBy: [["id", "desc"]], limit: MAX_LINKS });
    const photos = q.get("assets") === "true" ? await photosOf(c, rows) : null;
    const about = await inRequest(o, photos ? [...photos.values()].flat() : []);
    return successResponse(rows.map((r) => ({ ...linkWire(r, null, now), ...(photos?.has(r.id) ? { assetIds: photos.get(r.id)!.filter((a) => about.has(a)) } : {}) })), requestId);
  }
  const b = await bodyOf(request);
  const chosen = await choices(b, now);
  const refused = typeof chosen === "string" ? chosen : settleDownloads(chosen);
  if (typeof chosen === "string" || refused) return errorResponse("validation_failed", refused!, 400, requestId);
  if ((b.albumId === undefined) === (b.assetIds === undefined)) return errorResponse("validation_failed", "albumId, or assetIds, and not both", 400, requestId);
  if ((await c.count("photos_shared_link", { owner_id: actorId })) >= MAX_LINKS) return errorResponse("quota_exceeded", `A person has up to ${MAX_LINKS} shared links; delete some`, 409, requestId);

  let assetIds: string[] = [];
  let albumId: string | null = null;
  if (b.albumId !== undefined) {
    const album = typeof b.albumId === "string" && ALBUM_ID_RE.test(b.albumId) ? await new Albums(env, o.ctx).get(b.albumId, actorId) : null;
    if (!album) return errorResponse("not_found", "No such album", 404, requestId);
    if (album.role !== "owner") return errorResponse("album_forbidden", "Only the album's owner can share it by link", 403, requestId);
    albumId = album.id;
  } else {
    if (chosen.allow_upload) return errorResponse("validation_failed", "Only a link to an album takes uploads", 400, requestId);
    assetIds = assetIdsOf(b.assetIds) ?? [];
    const mine = await editableAssets<AssetRow>(env, o.ctx, o.viewer, assetIds);
    if (assetIds.length === 0 || mine.filter((a) => a.trashed_at === null && a.visibility !== "locked").length !== assetIds.length) return errorResponse("asset_not_found", "assetIds: 1 to 500 photos that are yours to share", 404, requestId);
    if ((await encryptedAssets(o.s, assetIds)).size > 0) return encrypted(requestId);
  }
  const key = newKey();
  const id = newId("shl", now);
  await c.atomically([
    c.insertStatement("photos_shared_link", { ...chosen, id, owner_id: actorId, kind: albumId ? "album" : "individual", album_id: albumId, key_hash: await sha256Hex(key), created_at: now, updated_at: now }),
    ...(assetIds.length ? [c.insertManyStatement("photos_shared_link_asset", assetIds.map((a) => ({ link_id: id, asset_id: a })))] : []),
  ]);
  await o.s.atomically([change(o.s, "shared_link", `${actorId}/${id}`, "upsert", now)]);
  await emit(env, o.ctx, "photos.link.created", { kind: "photos_shared_link", id }, { linkId: id, albumId }, requestId);
  return successResponse(linkWire((await c.first<SharedLinkRow>("photos_shared_link", { id }))!, albumId ? null : assetIds.length, now, key), requestId, 201);
}

const encrypted = (requestId: string) => errorResponse("encrypted", "Encrypted photos cannot be shared by a link: whoever opens it has no key", 409, requestId);

export async function handleLink(request: Request, env: Env, org: string, linkId: string, renew: boolean, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const c = controlScope(env, o.ctx);
  const mine = { id: linkId, owner_id: actorId };
  if (!(await c.first("photos_shared_link", mine))) return errorResponse("not_found", "No such shared link", 404, requestId);
  const now = Date.now();
  let key: string | undefined;
  if (request.method === "DELETE") {
    await c.atomically([c.deleteStatement("photos_shared_link_asset", { link_id: linkId }), c.deleteStatement("photos_shared_link", mine)]);
    await o.s.atomically([change(o.s, "shared_link", `${actorId}/${linkId}`, "delete", now)]);
    return successResponse({ id: linkId, deleted: true }, requestId);
  }
  if (renew) {
    key = newKey();
    await c.update("photos_shared_link", mine, { key_hash: await sha256Hex(key), updated_at: now });
  } else if (request.method === "PATCH") {
    const chosen = await choices(await bodyOf(request), now);
    if (typeof chosen === "string") return errorResponse("validation_failed", chosen, 400, requestId);
    const link = (await c.first<SharedLinkRow>("photos_shared_link", mine))!;
    const refused = settleDownloads(chosen, link);
    if (refused) return errorResponse("validation_failed", refused, 400, requestId);
    if (chosen.allow_upload && link.kind !== "album") return errorResponse("validation_failed", "Only a link to an album takes uploads", 400, requestId);
    await c.update("photos_shared_link", mine, { ...chosen, updated_at: now });
  }
  if (request.method !== "GET") await o.s.atomically([change(o.s, "shared_link", `${actorId}/${linkId}`, "upsert", now)]);
  const row = (await c.first<SharedLinkRow>("photos_shared_link", mine))!;
  return successResponse(linkWire(row, row.kind === "album" ? null : (await inRequest(o, (await photosOf(c, [row])).get(linkId)!)).size, now, key), requestId);
}

/** Puts photos in a link to single photos, or takes them out. What visitors see changes at once. */
export async function handleLinkAssets(request: Request, env: Env, org: string, linkId: string, remove: boolean, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const c = controlScope(env, o.ctx);
  const link = await c.first<SharedLinkRow>("photos_shared_link", { id: linkId, owner_id: actorId });
  if (!link) return errorResponse("not_found", "No such shared link", 404, requestId);
  if (link.kind !== "individual") return errorResponse("validation_failed", "A link to an album shows what is in the album", 400, requestId);
  const ids = assetIdsOf((await bodyOf(request)).assetIds);
  if (!ids?.length) return errorResponse("validation_failed", "assetIds: 1 to 500 asset ids", 400, requestId);
  const now = Date.now();
  const has = new Set((await photosOf(c, [link])).get(linkId));
  const touched = async () => {
    await c.update("photos_shared_link", { id: linkId, owner_id: actorId }, { updated_at: now });
    await o.s.atomically([change(o.s, "shared_link", `${actorId}/${linkId}`, "upsert", now)]);
  };
  if (remove) {
    const about = await inRequest(o, ids);
    const removed = ids.filter((id) => has.has(id) && about.has(id));
    for (let i = 0; i < removed.length; i += 90) await c.delete("photos_shared_link_asset", { link_id: linkId, asset_id: { in: removed.slice(i, i + 90) } });
    if (removed.length) await touched();
    return successResponse({ removed }, requestId);
  }
  if ((await encryptedAssets(o.s, ids)).size > 0) return encrypted(requestId);
  const mine = new Set((await editableAssets<AssetRow>(env, o.ctx, o.viewer, ids)).filter((a) => a.trashed_at === null && a.visibility !== "locked").map((a) => a.id));
  const added = ids.filter((id) => mine.has(id) && !has.has(id));
  if (has.size + added.length > MAX_ASSETS) return errorResponse("quota_exceeded", `A link shows up to ${MAX_ASSETS} photos; share an album instead`, 409, requestId);
  if (added.length) {
    await c.atomically([c.insertManyStatement("photos_shared_link_asset", added.map((a) => ({ link_id: linkId, asset_id: a })), { skip: true })]);
    await touched();
  }
  return successResponse({ added, refused: ids.filter((id) => !mine.has(id) && !has.has(id)) }, requestId);
}
