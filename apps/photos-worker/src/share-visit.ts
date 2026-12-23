import type { SharedAsset, SharedView } from "@saas/contracts/photos";
import { encryptedOf, Albums, contextForTenant, controlScope, editableAssets, indexScope, sharedLinkByKey, takeLinkTry, takeLinkUpload, viewerOf, type AlbumRow, type IndexScope, type SharedLinkRow, type TenantContext } from "@saas/photos-db";
import { isMember } from "./access.js";
import { assetViews, type AssetPart, type AssetRow } from "./assets.js";
import { albumAssetId, change } from "./changes.js";
import { albumPhotos, archive, bundles, planOf, split } from "./downloads.js";
import { encryptedAssets } from "./encryption.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { assetFile } from "./library.js";
import { mediaOf } from "./media.js";
import { ASSET_ID_RE, badCursor, bodyOf, iso, pageResponse } from "./open.js";
import { askKeeper, recheckInAlbum } from "./placement.js";
import { KEY_RE, newPass, sha256Hex, validPass, verifyPassword } from "./passwords.js";
import { storeAsset } from "./store-asset.js";

// What someone with a shared link can do, without signing in (PXA-7). api-edge
// sends these on with no actor, and limits them by address.
//
//   GET   /v1/public/photos/shares/{key}
//   POST  /v1/public/photos/shares/{key}:unlock       {password} → {pass}
//   GET   /v1/public/photos/shares/{key}/assets       ?cursor=
//   GET   /v1/public/photos/shares/{key}/assets/{ast}/{part}
//   POST  /v1/public/photos/shares/{key}/assets       the body is the file
//   GET   /v1/public/photos/shares/{key}/archives     what its photos fill as ZIP files
//   GET   /v1/public/photos/shares/{key}/archives/{n} one of them, from 1
//
// Every request starts again from the key: the link must exist, not have
// expired, its maker must still belong to the workspace and still own the
// album (or be able to share the photos), and each photo must be in it, not in
// the trash and not locked. A visitor learns only what the link shares: no
// names, dates or places unless it shows them, and never who owns what. An
// original says all of that itself, so where details are not shown no byte of
// one leaves: not as a download, not as a video to play.

const KEY = "\\/v1\\/public\\/photos\\/shares\\/([^/:]{1,64})";
export const VISIT_RE = new RegExp(`^${KEY}$`);
export const VISIT_UNLOCK_RE = new RegExp(`^${KEY}:unlock$`);
export const VISIT_ARCHIVES_RE = new RegExp(`^${KEY}\\/archives(?:\\/([1-9]\\d{0,3}))?$`);
export const VISIT_ASSETS_RE = new RegExp(`^${KEY}\\/assets$`);
export const VISIT_ASSET_RE = new RegExp(`^${KEY}\\/assets\\/(ast_[0-9A-HJKMNP-TV-Z]{26})\\/(thumbnail|preview|original|playback|motion)$`);

const PAGE = 200;
const PASS_MS = 12 * 60 * 60_000;
/** Wrong passwords in a row before a link takes none for a while. */
const MISSES = 10;
const REFUSE_MS = 15 * 60_000;
/** Files visitors may add through one link. */
export const LINK_UPLOADS = 1000;

interface Visit {
  env: Env;
  link: SharedLinkRow;
  ctx: TenantContext;
  s: IndexScope;
  /** Null for a link to single photos. */
  album: AlbumRow | null;
  requestId: string;
}

/** Same words for a key that never was, one that was deleted, and one whose maker has gone. */
const gone = (requestId: string) => errorResponse("not_found", "This link does not work. Ask whoever sent it for a new one.", 404, requestId);

/** The maker's place in the workspace, asked at most once a minute: a page of thumbnails is one question, not two hundred. */
const makers = new Map<string, { until: number; ok: boolean }>();
async function makerStays(env: Env, ctx: TenantContext, userId: string, requestId: string, now: number): Promise<boolean> {
  const k = `${ctx.orgId}/${userId}`;
  const known = makers.get(k);
  if (known && known.until > now) return known.ok;
  const ok = await isMember(env.MEMBERSHIP_WORKER, userId, ctx.orgId, requestId);
  if (makers.size > 1000) makers.clear();
  if (ok) makers.set(k, { until: now + 60_000, ok });
  return ok;
}

/** The link behind a key, checked in full except for its password. */
async function find(env: Env, key: string, requestId: string, now: number): Promise<Visit | Response> {
  const link = KEY_RE.test(key) ? await sharedLinkByKey(env, await sha256Hex(key)) : null;
  if (!link) return gone(requestId);
  if (link.expires_at !== null && link.expires_at <= now) return errorResponse("share_expired", "This link has expired", 410, requestId);
  const ctx = await contextForTenant(env, link.tenant_id, link.owner_id);
  if (!ctx || !(await makerStays(env, ctx, link.owner_id, requestId, now))) return gone(requestId);
  const album = link.album_id ? await new Albums(env, ctx).get(link.album_id, link.owner_id) : null;
  if (link.kind === "album" && album?.role !== "owner") return gone(requestId);
  return { env, link, ctx, s: indexScope(env, ctx), album, requestId };
}

/** `find`, and the password's pass where there is one. A picture's address carries it, since an <img> sends no header. */
async function enter(request: Request, env: Env, key: string, requestId: string): Promise<Visit | Response> {
  const now = Date.now();
  const v = await find(env, key, requestId, now);
  if (v instanceof Response || v.link.password_hash === null) return v;
  const pass = request.headers.get("x-share-pass") ?? new URL(request.url).searchParams.get("pass");
  return (await validPass(pass, v.link.id, v.link.password_hash, now)) ? v : errorResponse("share_password_required", "This link has a password", 401, requestId);
}

/** A visitor has no key: an encrypted photo is not shared by any link, also when its album is. */
async function readable(v: Visit, rows: AssetRow[]): Promise<AssetRow[]> {
  const sealed = await encryptedAssets(v.s, rows.map((r) => r.id));
  return rows.filter((r) => !sealed.has(r.id));
}

/** Of these photos, the ones the link shares now; all of them, for a link to single photos. */
async function shared(v: Visit, ids?: string[]): Promise<AssetRow[]> {
  if (v.album) return readable(v, await new Albums(v.env, v.ctx).shown<AssetRow>(v.album.id, ids ?? []));
  const listed = (await controlScope(v.env, v.ctx).select<{ asset_id: string }>("photos_shared_link_asset", { link_id: v.link.id, ...(ids ? { asset_id: { in: ids } } : {}) }, { columns: ["asset_id"] })).map((r) => r.asset_id);
  const rows = await editableAssets<AssetRow>(v.env, v.ctx, await viewerOf(v.env, v.ctx), listed);
  return (await readable(v, rows)).filter((r) => r.trashed_at === null && r.visibility !== "locked").sort((a, b) => b.taken_at - a.taken_at || (a.id < b.id ? 1 : -1));
}

/** Names, dates, and what the files say of themselves. */
const details = (v: Visit): boolean => v.link.show_metadata === 1;
const downloads = (v: Visit): boolean => details(v) && v.link.allow_download === 1;

/** Of these photos and videos, those whose video there is a made copy of. */
async function madeVideos(v: Visit, rows: AssetRow[]): Promise<Set<string>> {
  const media = await mediaOf(v.s, rows.map((r) => r.id));
  const of = new Map(rows.map((r) => [media.get(r.id)?.motion_asset_id ?? r.id, r.id]));
  const made = of.size ? await v.s.select<{ asset_id: string }>("photos_derivative", { asset_id: { in: [...of.keys()] }, kind: "video_preview" }, { columns: ["asset_id"] }) : [];
  return new Set(made.map((d) => of.get(d.asset_id)!));
}

async function wire(v: Visit, rows: AssetRow[]): Promise<SharedAsset[]> {
  const words = details(v);
  const plays = words ? null : await madeVideos(v, rows);
  return (await assetViews(v.s, rows)).map((a) => ({
    id: a.id, kind: a.kind, width: a.width, height: a.height, durationMs: a.durationMs, thumbnail: a.thumbnail, playback: plays && !plays.has(a.id) ? null : a.playback, motion: a.motion && (!plays || plays.has(a.id)),
    ...(downloads(v) ? { mime: a.mime, sizeBytes: a.sizeBytes } : {}),
    ...(words ? { name: a.originalName, takenAt: a.takenAt } : {}),
  }));
}

/** How many photos a visitor finds in the album, and the one on its cover: of those they can see. */
async function albumFace(v: Visit, album: NonNullable<Visit["album"]>): Promise<{ n: number; cover: string | null }> {
  if ((await controlScope(v.env, v.ctx).count("photos_library_encryption", { withdrawn_at: null })) === 0) return { n: album.n, cover: album.chosen ?? album.newest };
  const rows = await readable(v, await albumPhotos(v.env, v.ctx, album));
  const newest = [...rows].sort((a, b) => b.taken_at - a.taken_at)[0];
  return { n: rows.length, cover: rows.some((r) => r.id === album.chosen) ? album.chosen : (newest?.id ?? null) };
}

async function view(v: Visit): Promise<Response> {
  const face = v.album && (await albumFace(v, v.album));
  const data: SharedView = {
    kind: v.link.kind, title: v.album?.name ?? null, description: v.link.description ?? (v.album?.description || null), assetCount: face ? face.n : (await shared(v)).length,
    coverAssetId: face ? face.cover : null, allowUpload: v.link.allow_upload === 1, allowDownload: downloads(v), showMetadata: details(v),
    expiresAt: v.link.expires_at === null ? null : iso(v.link.expires_at),
  };
  return successResponse(data, v.requestId);
}

async function unlock(request: Request, env: Env, key: string, requestId: string): Promise<Response> {
  const now = Date.now();
  const v = await find(env, key, requestId, now);
  if (v instanceof Response) return v;
  const { link, ctx } = v;
  if (link.password_hash === null) return errorResponse("validation_failed", "This link has no password", 400, requestId);
  const { password } = await bodyOf(request);
  if (typeof password !== "string" || password.length > 200) return errorResponse("validation_failed", "password is required", 400, requestId);
  if (!(await takeLinkTry(env, ctx, link.id, MISSES, now, now + REFUSE_MS))) {
    const res = errorResponse("rate_limited", "Too many wrong passwords. Try again later.", 429, requestId);
    res.headers.set("retry-after", String(REFUSE_MS / 1000));
    return res;
  }
  if (!(await verifyPassword(password, link.password_hash))) return errorResponse("share_password_wrong", "That is not the password", 401, requestId);
  await controlScope(env, ctx).update("photos_shared_link", { id: link.id }, { misses: 0, refuse_until: null });
  const until = Math.min(now + PASS_MS, link.expires_at ?? Infinity);
  return successResponse({ pass: await newPass(link.id, link.password_hash, until), expiresAt: iso(until) }, requestId);
}

/** Everything the link shares, as ZIP files: which there are, or one of them. */
async function archives(v: Visit, n: number | null): Promise<Response> {
  if (!downloads(v)) return errorResponse("share_forbidden", "This link does not allow downloads", 403, v.requestId);
  const parts = split(await bundles(v.s, v.album ? await readable(v, await albumPhotos(v.env, v.ctx, v.album)) : await shared(v)));
  if (n === null) return successResponse(planOf(parts), v.requestId);
  const part = parts[n - 1];
  if (!part) return errorResponse("not_found", "There is no such archive", 404, v.requestId);
  const title = (v.album?.name ?? "Photos").replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ").trim().slice(0, 100) || "Photos";
  return archive(v.env, v.ctx, v.s, part, parts.length > 1 ? `${title} ${n}` : title, v.requestId);
}

/** A visitor's photo goes to the album owner's own library, and into the album. */
async function upload(request: Request, v: Visit): Promise<Response> {
  const { env, ctx, s, link, album, requestId } = v;
  if (link.allow_upload !== 1 || !album) return errorResponse("share_forbidden", "This link does not take photos", 403, requestId);
  const viewer = await viewerOf(env, ctx);
  const own = [...viewer.libraries].filter(([, role]) => role === "owner").map(([id]) => id);
  // A visitor's browser has no key to encrypt with.
  const sealed = await encryptedOf(env, ctx, own);
  const library = own.find((id) => !sealed.has(id));
  if (!library) return errorResponse("share_forbidden", "This link does not take photos", 403, requestId);
  if (!(await takeLinkUpload(env, ctx, link.id, LINK_UPLOADS))) return errorResponse("quota_exceeded", "This link has taken all the photos it can", 409, requestId);
  // Only what a file is, not what an owner's own app may say about it.
  const headers = new Headers();
  for (const h of ["content-type", "content-length", "x-pixelroll-filename", "x-pixelroll-taken-at"]) {
    const value = request.headers.get(h);
    if (value) headers.set(h, value);
  }
  const stored = await storeAsset(new Request(request.url, { method: "POST", headers, body: request.body, duplex: "half" } as RequestInit), env, ctx, s, library, link.owner_id, requestId);
  if (stored instanceof Response) return stored;
  const now = Date.now();
  const row = await s.first<AssetRow>("photos_asset", { id: stored.asset.id, trashed_at: null, visibility: { not: "locked" } });
  const there = row && (await s.first("photos_album_asset", { album_id: album.id, asset_id: row.id }));
  if (row && !there) {
    const again = await recheckInAlbum(env, ctx, s, album.id, [row.id], now);
    await s.atomically([
      ...again,
      s.insertManyStatement("photos_album_asset", [{ album_id: album.id, asset_id: row.id, added_by: link.id, added_at: now }], { skip: true }),
      change(s, "album_asset", albumAssetId(album.id, row.id), "upsert", now),
      change(s, "album", album.id, "upsert", now),
    ]);
    if (again.length) await askKeeper(env, ctx, requestId);
  }
  // Not whether the owner already had this photo: that is theirs to know.
  return successResponse({ accepted: true }, requestId, 201);
}

export async function visit(request: Request, env: Env, pathname: string, requestId: string): Promise<Response | null> {
  const res = await answer(request, env, pathname, requestId);
  if (!res) return null;
  const headers = new Headers(res.headers);
  // The key is in the address: no page this leads to may learn it, and no search engine should list it.
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.delete("x-pixelroll-replica");
  // Kept a short while only: a link that is taken back should stop showing.
  headers.set("cache-control", res.ok && !/^application\/(json|zip)$/.test(headers.get("content-type") ?? "") ? "private, max-age=600" : "no-store");
  return new Response(res.body, { status: res.status, headers });
}

async function answer(request: Request, env: Env, pathname: string, requestId: string): Promise<Response | null> {
  const no = () => errorResponse("unsupported", "Method not allowed", 405, requestId);
  const whole = VISIT_RE.exec(pathname);
  if (whole) {
    if (request.method !== "GET") return no();
    const v = await enter(request, env, whole[1]!, requestId);
    return v instanceof Response ? v : view(v);
  }
  const pass = VISIT_UNLOCK_RE.exec(pathname);
  if (pass) return request.method === "POST" ? unlock(request, env, pass[1]!, requestId) : no();
  const list = VISIT_ASSETS_RE.exec(pathname);
  if (list) {
    if (request.method !== "GET" && request.method !== "POST") return no();
    const v = await enter(request, env, list[1]!, requestId);
    if (v instanceof Response) return v;
    if (request.method === "POST") return upload(request, v);
    if (!v.album) return pageResponse(await wire(v, await shared(v)), null, requestId);
    // A page's cursor for a visitor is the photo alone: ours has the moment it was taken.
    const given = new URL(request.url).searchParams.get("cursor");
    const last = given && ASSET_ID_RE.test(given) ? await v.s.first<AssetRow>("photos_asset", { id: given }) : null;
    if (given !== null && !(last && (await v.s.first("photos_album_asset", { album_id: v.album.id, asset_id: last.id })))) return badCursor(requestId);
    const after = last && { takenAt: last.taken_at, id: last.id };
    const rows = await new Albums(env, v.ctx).assets<AssetRow>(v.album.id, { limit: PAGE, order: v.album.sort, after });
    return pageResponse(await wire(v, await readable(v, rows)), rows.length === PAGE ? rows.at(-1)!.id : null, requestId);
  }
  const zip = VISIT_ARCHIVES_RE.exec(pathname);
  if (zip) {
    if (request.method !== "GET") return no();
    const v = await enter(request, env, zip[1]!, requestId);
    return v instanceof Response ? v : archives(v, zip[2] ? Number(zip[2]) : null);
  }
  const file = VISIT_ASSET_RE.exec(pathname);
  if (!file) return null;
  if (request.method !== "GET") return no();
  const v = await enter(request, env, file[1]!, requestId);
  if (v instanceof Response) return v;
  const [row] = await shared(v, [file[2]!]);
  if (!row) return errorResponse("asset_not_found", "That photo is not shared here", 404, requestId);
  if (file[3] === "original" && !downloads(v)) return errorResponse("share_forbidden", "This link does not allow downloads", 403, requestId);
  const res = await assetFile(request, env, v.ctx, v.s, details(v) ? row : { ...row, original_name: null }, file[3] as AssetPart, requestId, !details(v));
  return res;
}
