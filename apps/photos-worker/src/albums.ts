import type { AlbumMember, PhotoAlbum } from "@saas/contracts/photos";
import { Albums, controlScope, editableAssets, newId, type AlbumRow } from "@saas/photos-db";
import { isMember } from "./access.js";
import { assetViews, type AssetRow } from "./assets.js";
import { access, albumAssetId, change, changes } from "./changes.js";
import type { Env } from "./env.js";
import { emit } from "./events.js";
import { errorResponse, successResponse } from "./http.js";
import { ASSET_ID_RE, assetIdsOf, badCursor, bodyOf, cursorAfter, inRequest, iso, open, pageResponse, readCursor, USER_ID_RE, type Opened } from "./open.js";
import { askKeeper, recheckInAlbum } from "./placement.js";

// Albums, and sharing them inside the workspace (photos-api design §2; PXA-6).
//
//   GET|POST          …/photos/albums            ?asset=ast_…
//   GET|PATCH|DELETE  …/photos/albums/{alb}
//   GET|POST          …/photos/albums/{alb}/assets          ?cursor=  {assetIds}
//   POST              …/photos/albums/{alb}/assets:remove   {assetIds}
//   PUT|DELETE        …/photos/albums/{alb}/members/{usr}   {role}
//
// Its owner does everything; an editor adds and removes photos; a viewer looks.
// Someone an album is not shared with is told there is no such album. A person
// adds only photos that are theirs to share: their own, or from a library they
// edit, never what someone else shared with them.

const ALBUM = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/albums\\/(alb_[0-9A-HJKMNP-TV-Z]{26})";
export const ALBUMS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/albums$/;
export const ALBUM_RE = new RegExp(`^${ALBUM}$`);
export const ALBUM_ASSETS_RE = new RegExp(`^${ALBUM}\\/assets$`);
export const ALBUM_REMOVE_RE = new RegExp(`^${ALBUM}\\/assets:remove$`);
export const ALBUM_MEMBER_RE = new RegExp(`^${ALBUM}\\/members\\/([a-z]{2,4}_[0-9A-Za-z_-]{1,64})$`);

const PAGE = 200;
const MAX_MEMBERS = 100;
const RANK = { viewer: 0, editor: 1, owner: 2 } as const;

export async function albumWire(o: Opened, a: AlbumRow, detail = false): Promise<PhotoAlbum> {
  const members = detail ? await o.s.select<{ user_id: string; role: AlbumMember["role"]; added_at: number }>("photos_album_member", { album_id: a.id }, { orderBy: [["added_at", "asc"]] }) : null;
  return {
    id: a.id, ownerId: a.owner_id, name: a.name, description: a.description, role: a.role, shared: a.members > 0, assetCount: a.n, coverAssetId: a.chosen ?? a.newest,
    from: a.first_at === null ? null : iso(a.first_at), to: a.last_at === null ? null : iso(a.last_at), activity: a.activity === 1, order: a.sort,
    createdAt: iso(a.created_at), updatedAt: iso(a.updated_at),
    ...(members ? { members: members.map((m) => ({ userId: m.user_id, role: m.role, since: iso(m.added_at) })) } : {}),
  };
}

/** The album, for a person with at least this role in it. */
export async function openAlbum(env: Env, org: string, albumId: string, actorId: string, requestId: string, need: keyof typeof RANK = "viewer"): Promise<(Opened & { album: AlbumRow }) | Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const album = await new Albums(env, o.ctx).get(albumId, actorId);
  if (!album) return errorResponse("not_found", "No such album", 404, requestId);
  if (RANK[album.role] < RANK[need]) return errorResponse("album_forbidden", need === "owner" ? "Only the album's owner can do that" : "You can only look at this album", 403, requestId);
  return { ...o, album };
}

const text = (v: unknown, most: number): string | null => (typeof v === "string" && [...v.trim()].length <= most ? v.trim() : null);

/** Statements that put photos in an album, for those not in it yet; each is a change of its own. */
export async function adding(o: Opened, albumId: string, assetIds: string[], now: number): Promise<{ statements: D1PreparedStatement[]; added: string[]; refused: string[] }> {
  const allowed = new Set((await editableAssets<AssetRow>(o.env, o.ctx, o.viewer, assetIds)).filter((a) => a.trashed_at === null && a.visibility !== "locked" && a.visibility !== "hidden").map((a) => a.id));
  const inIt = new Set((await o.s.select<{ asset_id: string }>("photos_album_asset", { album_id: albumId, asset_id: { in: assetIds } }, { columns: ["asset_id"] })).map((r) => r.asset_id));
  const added = assetIds.filter((id) => allowed.has(id) && !inIt.has(id));
  return {
    added,
    refused: assetIds.filter((id) => !allowed.has(id) && !inIt.has(id)),
    statements: added.length
      ? [
          o.s.insertManyStatement("photos_album_asset", added.map((id) => ({ album_id: albumId, asset_id: id, added_by: o.ctx.actorId, added_at: now })), { skip: true }),
          changes(o.s, "album_asset", added.map((id) => albumAssetId(albumId, id)), "upsert", now),
        ]
      : [],
  };
}

export async function handleAlbums(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  if (request.method === "GET") {
    const asset = new URL(request.url).searchParams.get("asset");
    if (asset !== null && !ASSET_ID_RE.test(asset)) return errorResponse("validation_failed", "asset: an asset id", 400, requestId);
    const rows = await new Albums(env, o.ctx).list(actorId, asset ?? undefined);
    return successResponse(await Promise.all(rows.map((r) => albumWire(o, r))), requestId);
  }
  const b = await bodyOf(request);
  const name = text(b.name, 500);
  const description = b.description === undefined ? "" : text(b.description, 5000);
  const assetIds = b.assetIds === undefined ? [] : assetIdsOf(b.assetIds);
  if (!name || description === null || !assetIds) return errorResponse("validation_failed", "name: 1 to 500 characters; description: up to 5,000; assetIds: up to 500", 400, requestId);
  const now = Date.now();
  const id = newId("alb", now);
  const add = await adding(o, id, assetIds, now);
  await o.s.atomically([o.s.insertStatement("photos_album", { id, owner_id: actorId, name, description, created_at: now, updated_at: now }), change(o.s, "album", id, "upsert", now), ...add.statements]);
  return successResponse(await albumWire(o, (await new Albums(env, o.ctx).get(id, actorId))!, true), requestId, 201);
}

export async function handleAlbum(request: Request, env: Env, org: string, albumId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openAlbum(env, org, albumId, actorId, requestId, request.method === "GET" ? "viewer" : "owner");
  if (o instanceof Response) return o;
  if (request.method === "GET") return successResponse(await albumWire(o, o.album, true), requestId);
  const now = Date.now();
  if (request.method === "DELETE") {
    // Its links first: they are in another database, and must not outlive it.
    const c = controlScope(env, o.ctx);
    const links = await c.select<{ id: string }>("photos_shared_link", { album_id: albumId }, { columns: ["id"] });
    const members = await o.s.select<{ user_id: string }>("photos_album_member", { album_id: albumId }, { columns: ["user_id"] });
    await c.delete("photos_shared_link", { album_id: albumId });
    await o.s.atomically([
      ...(["photos_activity", "photos_album_member", "photos_album_setting", "photos_album_asset"] as const).map((t) => o.s.deleteStatement(t, { album_id: albumId })),
      o.s.deleteStatement("photos_album", { id: albumId }),
      change(o.s, "album", albumId, "delete", now),
      ...links.map((l) => change(o.s, "shared_link", `${o.album.owner_id}/${l.id}`, "delete", now)),
      ...[actorId, ...members.map((m) => m.user_id)].map((u) => access(o.s, u, "album", albumId, "delete", now)),
    ]);
    return successResponse({ id: albumId, deleted: true }, requestId);
  }
  const b = await bodyOf(request);
  const patch: Record<string, string | number | null> = { updated_at: now };
  if (b.name !== undefined) patch.name = text(b.name, 500) || null;
  if (b.description !== undefined) patch.description = text(b.description, 5000);
  if (patch.name === null || patch.description === null) return errorResponse("validation_failed", "name: 1 to 500 characters; description: up to 5,000", 400, requestId);
  if (b.coverAssetId !== undefined) {
    const cover = b.coverAssetId;
    if (cover !== null && !(typeof cover === "string" && (await new Albums(env, o.ctx).shown(albumId, [cover])).length)) return errorResponse("validation_failed", "coverAssetId: a photo in the album, or null for the newest", 400, requestId);
    patch.cover_asset_id = cover as string | null;
  }
  if ((b.activity !== undefined && typeof b.activity !== "boolean") || (b.order !== undefined && b.order !== "asc" && b.order !== "desc")) return errorResponse("validation_failed", "activity: true or false; order: asc or desc", 400, requestId);
  await o.s.atomically([
    o.s.updateStatement("photos_album", { id: albumId }, patch),
    ...(b.activity !== undefined || b.order !== undefined
      ? [o.s.upsertStatement("photos_album_setting", ["album_id"], { album_id: albumId, activity: (b.activity ?? o.album.activity === 1) ? 1 : 0, sort: (b.order as string | undefined) ?? o.album.sort })]
      : []),
    change(o.s, "album", albumId, "upsert", now),
  ]);
  return successResponse(await albumWire(o, (await new Albums(env, o.ctx).get(albumId, actorId))!, true), requestId);
}

export async function handleAlbumAssets(request: Request, env: Env, org: string, albumId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openAlbum(env, org, albumId, actorId, requestId, request.method === "GET" ? "viewer" : "editor");
  if (o instanceof Response) return o;
  if (request.method === "GET") {
    const after = readCursor(new URL(request.url).searchParams.get("cursor"));
    if (after === "bad") return badCursor(requestId);
    const rows = await new Albums(env, o.ctx).assets<AssetRow>(albumId, { limit: PAGE, order: o.album.sort, after });
    return pageResponse(await assetViews(o.s, rows, o.viewer), cursorAfter(rows, PAGE), requestId);
  }
  const assetIds = assetIdsOf((await bodyOf(request)).assetIds);
  if (!assetIds?.length) return errorResponse("validation_failed", "assetIds: 1 to 500 asset ids", 400, requestId);
  const now = Date.now();
  const add = await adding(o, albumId, assetIds, now);
  const again = await recheckInAlbum(env, o.ctx, o.s, albumId, add.added, now);
  if (add.added.length) await o.s.atomically([...add.statements, ...again, o.s.updateStatement("photos_album", { id: albumId }, { updated_at: now }), change(o.s, "album", albumId, "upsert", now)]);
  if (again.length) await askKeeper(env, o.ctx, requestId);
  return successResponse({ added: add.added, refused: add.refused }, requestId);
}

export async function handleAlbumRemove(request: Request, env: Env, org: string, albumId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openAlbum(env, org, albumId, actorId, requestId, "editor");
  if (o instanceof Response) return o;
  const assetIds = assetIdsOf((await bodyOf(request)).assetIds);
  if (!assetIds?.length) return errorResponse("validation_failed", "assetIds: 1 to 500 asset ids", 400, requestId);
  const removed = (await o.s.select<{ asset_id: string }>("photos_album_asset", { album_id: albumId, asset_id: { in: [...(await inRequest(o, assetIds))] } }, { columns: ["asset_id"] })).map((r) => r.asset_id);
  const now = Date.now();
  if (removed.length) {
    const again = await recheckInAlbum(env, o.ctx, o.s, albumId, removed, now);
    await o.s.atomically([
      ...again,
      o.s.deleteStatement("photos_activity", { album_id: albumId, asset_id: { in: removed } }),
      o.s.deleteStatement("photos_album_asset", { album_id: albumId, asset_id: { in: removed } }),
      o.s.updateStatement("photos_album", { id: albumId }, { updated_at: now }),
      changes(o.s, "album_asset", removed.map((id) => albumAssetId(albumId, id)), "delete", now),
      change(o.s, "album", albumId, "upsert", now),
    ]);
    if (again.length) await askKeeper(env, o.ctx, requestId);
  }
  return successResponse({ removed }, requestId);
}

/** PUT {role: editor | viewer} by the owner; DELETE by the owner, or by the person leaving. */
export async function handleAlbumMember(request: Request, env: Env, org: string, albumId: string, userId: string, actorId: string, requestId: string): Promise<Response> {
  const leaving = request.method === "DELETE" && userId === actorId;
  const o = await openAlbum(env, org, albumId, actorId, requestId, leaving ? "viewer" : "owner");
  if (o instanceof Response) return o;
  if (userId === o.album.owner_id) return errorResponse("validation_failed", "An album keeps its owner", 400, requestId);
  const now = Date.now();
  if (request.method === "DELETE") {
    await o.s.atomically([o.s.deleteStatement("photos_album_member", { album_id: albumId, user_id: userId }), change(o.s, "album", albumId, "upsert", now), access(o.s, userId, "album", albumId, "delete", now)]);
    return successResponse({ userId, removed: true }, requestId);
  }
  const { role } = await bodyOf(request);
  if (role !== "editor" && role !== "viewer") return errorResponse("validation_failed", "role: editor or viewer", 400, requestId);
  if (!USER_ID_RE.test(userId) || !(await isMember(env.MEMBERSHIP_WORKER, userId, org, requestId))) return errorResponse("not_found", "No such person in this workspace", 404, requestId);
  const was = await o.s.first<{ added_at: number }>("photos_album_member", { album_id: albumId, user_id: userId });
  if (!was && o.album.members >= MAX_MEMBERS) return errorResponse("quota_exceeded", `An album is shared with up to ${MAX_MEMBERS} people`, 409, requestId);
  await o.s.atomically([
    o.s.upsertStatement("photos_album_member", ["album_id", "user_id"], { album_id: albumId, user_id: userId, role, added_by: actorId, added_at: was?.added_at ?? now }),
    change(o.s, "album", albumId, "upsert", now),
  ]);
  if (!was) await emit(env, o.ctx, "photos.album.shared", { kind: "photos_album", id: albumId }, { albumId, userId, role }, requestId);
  return successResponse({ userId, role, since: iso(was?.added_at ?? now) } satisfies AlbumMember, requestId);
}
