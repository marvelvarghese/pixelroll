import type { PhotoActivity } from "@saas/contracts/photos";
import { Albums, newId } from "@saas/photos-db";
import { openAlbum } from "./albums.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { ASSET_ID_RE, bodyOf, inRequest, iso, pageResponse } from "./open.js";

// Likes and comments on a shared album, or on a photo in it (PXA-8). Everyone
// who sees the album sees them and can add one, unless its owner turned them
// off. A person deletes their own; the owner deletes any.
//
//   GET|POST  …/photos/albums/{alb}/activities   ?asset=&kind=&cursor=   {kind, assetId?, text?}
//   DELETE    …/photos/albums/{alb}/activities/{act}

const ALBUM = "\\/v1\\/organizations\\/([^/]+)\\/photos\\/albums\\/(alb_[0-9A-HJKMNP-TV-Z]{26})";
export const ACTIVITIES_RE = new RegExp(`^${ALBUM}\\/activities$`);
export const ACTIVITY_RE = new RegExp(`^${ALBUM}\\/activities\\/(act_[0-9A-HJKMNP-TV-Z]{26})$`);
const ID_RE = /^act_[0-9A-HJKMNP-TV-Z]{26}$/;
const PAGE = 100;

export interface ActivityRow {
  id: string;
  album_id: string;
  asset_id: string | null;
  user_id: string;
  kind: "like" | "comment";
  body: string | null;
  created_at: number;
}

export const activityWire = (r: ActivityRow): PhotoActivity => ({ id: r.id, albumId: r.album_id, assetId: r.asset_id, userId: r.user_id, kind: r.kind, text: r.body, createdAt: iso(r.created_at) });

export async function handleActivities(request: Request, env: Env, org: string, albumId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openAlbum(env, org, albumId, actorId, requestId);
  if (o instanceof Response) return o;
  const albums = new Albums(env, o.ctx);
  if (request.method === "GET") {
    const q = new URL(request.url).searchParams;
    const [asset, kind, cursor] = [q.get("asset"), q.get("kind"), q.get("cursor")];
    if ((asset !== null && !ASSET_ID_RE.test(asset)) || (kind !== null && kind !== "like" && kind !== "comment") || (cursor !== null && !ID_RE.test(cursor))) return errorResponse("validation_failed", "asset: an asset id; kind: like or comment; cursor: from the page before", 400, requestId);
    const rows = await o.s.select<ActivityRow>(
      "photos_activity",
      { album_id: albumId, ...(asset ? { asset_id: asset } : {}), ...(kind ? { kind } : {}), ...(cursor ? { id: { gt: cursor } } : {}) },
      { orderBy: [["id", "asc"]], limit: PAGE },
    );
    const on = env.LIBRARY_SCOPE ? new Set((await albums.shown<{ id: string }>(albumId, rows.flatMap((r) => r.asset_id ?? []))).map((a) => a.id)) : null;
    return pageResponse(rows.filter((r) => !on || r.asset_id === null || on.has(r.asset_id)).map(activityWire), rows.length === PAGE ? rows.at(-1)!.id : null, requestId);
  }
  if (o.album.activity !== 1) return errorResponse("album_forbidden", "The album's owner turned comments and likes off", 403, requestId);
  const b = await bodyOf(request);
  const assetId = b.assetId ?? null;
  if (assetId !== null && !(typeof assetId === "string" && ASSET_ID_RE.test(assetId) && (await albums.shown(albumId, [assetId])).length)) return errorResponse("asset_not_found", "That photo is not in the album", 404, requestId);
  const body = b.kind === "comment" && typeof b.text === "string" ? b.text.trim() : null;
  if (b.kind !== "like" && !(b.kind === "comment" && body && body.length <= 2000)) return errorResponse("validation_failed", "kind: like, or comment with text of 1 to 2,000 characters", 400, requestId);
  if (b.kind === "like") {
    const liked = await o.s.first<ActivityRow>("photos_activity", { album_id: albumId, asset_id: assetId as string | null, user_id: actorId, kind: "like" });
    if (liked) return successResponse(activityWire(liked), requestId);
  }
  const now = Date.now();
  const row: ActivityRow = { id: newId("act", now), album_id: albumId, asset_id: assetId as string | null, user_id: actorId, kind: b.kind, body, created_at: now };
  try {
    await o.s.atomically([o.s.insertStatement("photos_activity", { ...row }), change(o.s, "activity", `${albumId}/${row.id}`, "upsert", now)]);
  } catch (err) {
    // Liked twice at once: one like stands.
    const liked = b.kind === "like" ? await o.s.first<ActivityRow>("photos_activity", { album_id: albumId, asset_id: assetId as string | null, user_id: actorId, kind: "like" }) : null;
    if (!liked) throw err;
    return successResponse(activityWire(liked), requestId);
  }
  return successResponse(activityWire(row), requestId, 201);
}

export async function handleActivity(env: Env, org: string, albumId: string, activityId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openAlbum(env, org, albumId, actorId, requestId);
  if (o instanceof Response) return o;
  const row = await o.s.first<ActivityRow>("photos_activity", { id: activityId, album_id: albumId });
  if (!row || (row.asset_id !== null && !(await inRequest(o, [row.asset_id])).has(row.asset_id))) return errorResponse("not_found", "No such comment or like", 404, requestId);
  if (row.user_id !== actorId && o.album.role !== "owner") return errorResponse("album_forbidden", "Only its writer or the album's owner can delete that", 403, requestId);
  await o.s.atomically([o.s.deleteStatement("photos_activity", { id: activityId, album_id: albumId }), change(o.s, "activity", `${albumId}/${activityId}`, "delete", Date.now())]);
  return successResponse({ id: activityId, deleted: true }, requestId);
}

/** GET …/albums/{alb}/activities:count?asset= */
export const ACTIVITY_COUNT_RE = new RegExp(`^${ALBUM}\\/activities:count$`);
export async function handleActivityCount(request: Request, env: Env, org: string, albumId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await openAlbum(env, org, albumId, actorId, requestId);
  if (o instanceof Response) return o;
  const asset = new URL(request.url).searchParams.get("asset");
  if (asset !== null && !ASSET_ID_RE.test(asset)) return errorResponse("validation_failed", "asset: an asset id", 400, requestId);
  return successResponse(await new Albums(env, o.ctx).activityCounts(albumId, asset ?? undefined), requestId);
}
