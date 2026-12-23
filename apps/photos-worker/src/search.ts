import type { MapCluster, MapMarker, PhotoPlace, PhotosStats } from "@saas/contracts/photos";
import { Albums, AssetQuery, editingOf, SUGGEST, type AssetFilter, type SuggestField } from "@saas/photos-db";
import { countryCode, countryName, nearestPlace } from "@saas/places";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { fullViews } from "./feed.js";
import { timelinePartners } from "./partners.js";
import { assetIdsOf, badCursor, bodyOf, open, pageResponse, readCursor, USER_ID_RE, type Opened } from "./open.js";

// Finding photos by what is known about them (PXA-11): search, what a search
// box can suggest, the map, places, and how many there are. Only a person's own
// libraries are looked at. Search by meaning, and people, are the AI epic's.
//
//   POST …/photos/search               a filter (below), {order?, by?, limit?, cursor?}
//   POST …/photos/search:count         a filter: how many
//   POST …/photos/search:months        a filter: how many in each month
//   POST …/photos/search:markers       a filter: where they were taken
//   POST …/photos/search:values        a filter and a field: its values, each with its newest photo
//   GET  …/photos/search/suggestions   ?field=make&prefix=ap
//   GET  …/photos/map/markers          ?box=w,s,e,n&from=&before=
//   GET  …/photos/map/clusters         the same, and zoom=0…20
//   GET  …/photos/places               ?country=NP
//   GET  …/photos/statistics

export const SEARCH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/search$/;
export const SEARCH_AS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/search:(count|months|markers|values)$/;
export const REVERSE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/map\/place$/;
export const SUGGEST_RE = /^\/v1\/organizations\/([^/]+)\/photos\/search\/suggestions$/;
export const MARKERS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/map\/markers$/;
export const CLUSTERS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/map\/clusters$/;
export const PLACES_RE = /^\/v1\/organizations\/([^/]+)\/photos\/places$/;
export const STATS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/statistics$/;

const MARKERS = 20_000;
const CLUSTERS = 500;
const VISIBILITY = ["timeline", "archive", "hidden", "locked", "unlocked"];
const WITHOUT = [...Object.keys(SUGGEST), "rating"];
const ALBUM_ID_RE = /^alb_[0-9A-HJKMNP-TV-Z]{26}$/;
const TAG_ID_RE = /^tag_[0-9A-HJKMNP-TV-Z]{26}$/;
const PERSON_ID_RE = /^per_[0-9A-HJKMNP-TV-Z]{26}$/;
const KINDS = ["image", "video", "raw", "live"];

const libraries = (o: Opened): AssetFilter => ({ userId: o.ctx.actorId, libraryIds: [...o.viewer.libraries.keys()] });

/** A person's filter as ours; a string says what is wrong with it. */
export function readFilter(o: Opened, b: Record<string, unknown>): AssetFilter | string {
  const f: AssetFilter = libraries(o);
  for (const k of ["filename", "make", "model", "lensModel", "city", "state", "country", "tag", "folder", "description", "textInPhoto"] as const) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== "string" || (b[k] as string).length > 500) return `${k}: text`;
    f[k] = b[k] as string;
  }
  for (const [k, field] of [["takenAfter", "takenFrom"], ["takenBefore", "takenBefore"], ["addedAfter", "addedFrom"], ["addedBefore", "addedBefore"], ["updatedAfter", "updatedFrom"], ["updatedBefore", "updatedBefore"], ["trashedAfter", "trashedFrom"], ["trashedBefore", "trashedBefore"]] as const) {
    if (b[k] === undefined) continue;
    const t = typeof b[k] === "string" ? Date.parse(b[k] as string) : NaN;
    if (!Number.isFinite(t)) return `${k}: an ISO time`;
    f[field] = t;
  }
  for (const [k, field] of [["favourite", "favourite"], ["hasPlace", "hasPlace"], ["notInAlbum", "loose"], ["collapseStacks", "collapse"], ["leftBehind", "elsewhere"]] as const) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== "boolean") return `${k}: true or false`;
    f[field] = b[k] as boolean;
  }
  if (f.country && !/^[A-Z]{2}$/.test(f.country)) f.country = countryCode(f.country) ?? f.country;
  if (b.trashed !== undefined) {
    if (typeof b.trashed !== "boolean" && b.trashed !== "any") return "trashed: true, false or any";
    // Someone who only looks at a library does not go through its bin.
    if (b.trashed) f.trashed = editingOf(o.viewer);
    if (b.trashed === "any") f.live = true;
  }
  if (f.trashedFrom !== undefined || f.trashedBefore !== undefined) f.trashed ??= editingOf(o.viewer);
  if (b.assetIds !== undefined) {
    const ids = assetIdsOf(b.assetIds);
    if (!ids) return "assetIds: up to 500 asset ids";
    f.ids = ids;
  }
  if (b.checksumSha1 !== undefined) {
    if (typeof b.checksumSha1 !== "string" || !/^[0-9a-f]{40}$/.test(b.checksumSha1)) return "checksumSha1: 40 hex digits";
    f.checksumSha1 = b.checksumSha1;
  }
  for (const [k, re] of [["albumIds", ALBUM_ID_RE], ["tagIds", TAG_ID_RE], ["personIds", PERSON_ID_RE]] as const) {
    if (b[k] === undefined) continue;
    if (!Array.isArray(b[k]) || (b[k] as unknown[]).length > 50 || !(b[k] as unknown[]).every((x) => typeof x === "string" && re.test(x))) return `${k}: up to 50 ids`;
    f[k] = [...new Set(b[k] as string[])];
  }
  if (b.without !== undefined) {
    if (!Array.isArray(b.without) || !b.without.every((k) => WITHOUT.includes(k as string))) return `without: any of ${WITHOUT.join(", ")}`;
    f.without = b.without as NonNullable<AssetFilter["without"]>;
  }
  for (const [k, field] of [["ratingIs", "ratingIs"], ["minBytes", "minBytes"]] as const) {
    if (b[k] === undefined) continue;
    if (!Number.isInteger(b[k]) || (b[k] as number) < 0) return `${k}: a whole number`;
    f[field] = b[k] as number;
  }
  if (b.whose !== undefined) {
    if (b.whose !== "mine" && b.whose !== "others") return "whose: mine or others";
    f.whose = b.whose;
  }
  if (b.box !== undefined) {
    const box = boxOf(String(b.box));
    if (!box) return BOX;
    f.box = box;
  }
  if (b.libraryId !== undefined) {
    if (typeof b.libraryId !== "string" || !o.viewer.libraries.has(b.libraryId)) return "libraryId: a library of yours";
    f.libraryIds = [b.libraryId];
  }
  if (b.kinds !== undefined) {
    if (!Array.isArray(b.kinds) || !b.kinds.every((k) => KINDS.includes(k as string))) return `kinds: any of ${KINDS.join(", ")}`;
    f.kinds = b.kinds as string[];
  }
  if (b.visibility !== undefined) {
    if (!VISIBILITY.includes(b.visibility as string)) return `visibility: ${VISIBILITY.join(", ")}`;
    f.visibility = b.visibility as NonNullable<AssetFilter["visibility"]>;
  }
  if (b.rating !== undefined) {
    if (!Number.isInteger(b.rating) || (b.rating as number) < 1 || (b.rating as number) > 5) return "rating: 1 to 5";
    f.rating = b.rating as number;
  }
  if (b.query !== undefined) {
    if (typeof b.query !== "string" || b.query.length > 200) return "query: up to 200 characters";
    f.words = [...new Set(b.query.split(/\s+/).filter(Boolean))].slice(0, 6);
  }
  return f;
}

/** `readFilter`, and what has to be looked up for it: albums they may see, and partners. */
async function filterOf(o: Opened, b: Record<string, unknown>): Promise<AssetFilter | Response> {
  const f = readFilter(o, b);
  if (typeof f === "string") return errorResponse("validation_failed", f, 400, o.requestId);
  // Without saying otherwise: what is not archived, hidden or locked away.
  if (!f.trashed) f.visibility ??= f.albumIds ? "unlocked" : "timeline";
  if (f.albumIds) {
    const albums = new Albums(o.env, o.ctx);
    for (const id of f.albumIds) if (!(await albums.get(id, o.viewer.userId))) return errorResponse("not_found", "No such album", 404, o.requestId);
  }
  if (b.ownerId !== undefined && b.ownerId !== o.viewer.userId) {
    if (typeof b.ownerId !== "string" || !USER_ID_RE.test(b.ownerId) || !(await o.s.first("photos_partner", { sharer_id: b.ownerId, shared_with_id: o.viewer.userId }))) return errorResponse("not_found", "They do not share their photos with you", 404, o.requestId);
    // Which are their favourites is their own business.
    if (f.favourite !== undefined) return errorResponse("validation_failed", "favourite: only for your own photos", 400, o.requestId);
    return { ...f, libraryIds: [], partnerIds: [b.ownerId] };
  }
  if (b.partners === true && f.favourite === undefined && !f.trashed && !f.tagIds && !f.albumIds) f.partnerIds = await timelinePartners(o);
  return f;
}

export async function handleSearchAs(request: Request, env: Env, org: string, as: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const f = await filterOf(o, b);
  if (f instanceof Response) return f;
  const query = new AssetQuery(env, o.ctx);
  if (as === "count") return successResponse(await query.stats(f), requestId);
  if (as === "months") return successResponse((await query.buckets(f)).map((r) => ({ bucket: r.bucket, count: r.n })), requestId);
  if (as === "markers") return successResponse((await query.markers(f, MARKERS)).map((r): MapMarker & { countryName: string | null } => ({ assetId: r.id, lat: r.lat, lon: r.lon, city: r.city, state: r.state, country: r.country, countryName: r.country && countryName(r.country) })), requestId);
  if (typeof b.field !== "string" || !Object.hasOwn(SUGGEST, b.field)) return errorResponse("validation_failed", `field: ${Object.keys(SUGGEST).join(", ")}`, 400, requestId);
  const rows = await query.suggest(f, b.field as SuggestField, "", 1000);
  return successResponse(rows.map((r) => ({ value: r.value, count: r.n, coverAssetId: r.cover, ...(b.field === "country" ? { label: countryName(r.value) } : {}) })), requestId);
}

/** GET …/photos/map/place?lat=&lon=: the town there. Nobody else is asked. */
export async function handleReverse(request: Request, requestId: string): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const [lat, lon] = [q.get("lat"), q.get("lon")].map((x) => (x?.trim() ? Number(x) : NaN)) as [number, number];
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return errorResponse("validation_failed", "lat, lon: degrees", 400, requestId);
  const place = await nearestPlace(lat, lon);
  return successResponse(place && { ...place, countryName: countryName(place.country) }, requestId);
}

export async function handleSearch(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const f = await filterOf(o, b);
  if (f instanceof Response) return f;
  const [order, by, limit] = [b.order ?? "desc", b.by ?? "takenAt", b.limit ?? 100];
  if ((order !== "asc" && order !== "desc") || (by !== "takenAt" && by !== "addedAt" && by !== "size") || !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 500) return errorResponse("validation_failed", "order: asc or desc; by: takenAt, addedAt or size; limit: 1 to 500", 400, requestId);
  const offset = b.offset ?? 0;
  if (!Number.isInteger(offset) || (offset as number) < 0 || (offset as number) > 1_000_000) return errorResponse("validation_failed", "offset: 0 to 1,000,000", 400, requestId);
  const after = readCursor(typeof b.cursor === "string" ? b.cursor : null);
  if (after === "bad") return badCursor(requestId);
  const rows = await new AssetQuery(env, o.ctx).page<AssetRow>(f, { order, by: by === "addedAt" ? "created_at" : by === "size" ? "size_bytes" : "taken_at", limit: limit as number, after, offset: offset as number, shuffled: b.shuffled === true });
  const next = (r: AssetRow | undefined) => (r ? `${by === "addedAt" ? r.created_at : r.taken_at}.${r.id}` : null);
  // For who keeps a copy: all there is to say of each at once.
  if (b.full === true) return pageResponse(await fullViews(o, rows as never), rows.length === limit ? next(rows.at(-1)) : null, requestId);
  const last = rows.length === limit && b.shuffled !== true && by !== "size" ? rows.at(-1)! : null;
  return pageResponse(await assetViews(o.s, rows, o.viewer), last && `${by === "addedAt" ? last.created_at : last.taken_at}.${last.id}`, requestId);
}

export async function handleSuggest(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const field = q.get("field") ?? "";
  const prefix = q.get("prefix") ?? "";
  if (!Object.hasOwn(SUGGEST, field) || prefix.length > 100) return errorResponse("validation_failed", `field: ${Object.keys(SUGGEST).join(", ")}; prefix: up to 100 characters`, 400, requestId);
  const rows = await new AssetQuery(env, o.ctx).suggest({ ...libraries(o), visibility: "timeline" }, field as SuggestField, prefix, 50);
  return successResponse(rows.map((r) => ({ value: r.value, count: r.n, ...(field === "country" ? { label: countryName(r.value) } : {}) })), requestId);
}

const BOX = "box: west,south,east,north in degrees";
function boxOf(box: string): [number, number, number, number] | null {
  const n = box.split(",").map((x) => (x.trim() === "" ? NaN : Number(x)));
  return n.length !== 4 || n.some((x) => !Number.isFinite(x)) || Math.abs(n[0]!) > 180 || Math.abs(n[2]!) > 180 || Math.abs(n[1]!) > 90 || Math.abs(n[3]!) > 90 || n[1]! > n[3]! ? null : (n as [number, number, number, number]);
}

/** The part of the map, and of time, that is asked about. */
function mapFilter(o: Opened, q: URLSearchParams): AssetFilter | string {
  const f: AssetFilter = { ...libraries(o), visibility: "timeline" };
  const box = q.get("box");
  if (box !== null) {
    const n = boxOf(box);
    if (!n) return BOX;
    f.box = n;
  }
  for (const [k, field] of [["from", "takenFrom"], ["before", "takenBefore"]] as const) {
    const v = q.get(k);
    if (v === null) continue;
    const t = Date.parse(v);
    if (!Number.isFinite(t)) return `${k}: an ISO time`;
    f[field] = t;
  }
  if (q.get("favourite") === "true") f.favourite = true;
  return f;
}

export async function handleMap(request: Request, env: Env, org: string, clusters: boolean, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const q = new URL(request.url).searchParams;
  const f = mapFilter(o, q);
  if (typeof f === "string") return errorResponse("validation_failed", f, 400, requestId);
  const query = new AssetQuery(env, o.ctx);
  if (!clusters) {
    const rows = await query.markers(f, MARKERS);
    const data: MapMarker[] = rows.map((r) => ({ assetId: r.id, lat: r.lat, lon: r.lon, city: r.city, state: r.state, country: r.country }));
    return Response.json({ data, meta: { requestId, cursor: null, truncated: rows.length === MARKERS } });
  }
  const zoom = Number(q.get("zoom") ?? NaN);
  if (!Number.isInteger(zoom) || zoom < 0 || zoom > 20) return errorResponse("validation_failed", "zoom: 0 to 20", 400, requestId);
  // About a sixth of a map tile, so that neighbours do not overlap.
  const rows = await query.clusters(f, 60 / 2 ** zoom, CLUSTERS);
  return successResponse(rows.map((r): MapCluster => ({ count: r.n, lat: r.lat, lon: r.lon, coverAssetId: r.cover })), requestId);
}

export async function handlePlaces(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const country = new URL(request.url).searchParams.get("country") ?? undefined;
  if (country !== undefined && !/^[A-Z]{2}$/.test(country)) return errorResponse("validation_failed", "country: two capital letters", 400, requestId);
  const rows = await new AssetQuery(env, o.ctx).places({ ...libraries(o), visibility: "timeline" }, country);
  return successResponse(rows.map((r): PhotoPlace => ({ country: r.country, countryName: countryName(r.country), state: r.state, city: r.city, count: r.n, coverAssetId: r.cover })), requestId);
}

export async function handleStats(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const query = new AssetQuery(env, o.ctx);
  const mine = libraries(o);
  const [timeline, archive, trash, favourites, albums] = await Promise.all([
    query.stats({ ...mine, visibility: "timeline" }), query.stats({ ...mine, visibility: "archive" }), query.stats({ ...mine, trashed: editingOf(o.viewer) }), query.stats({ ...mine, favourite: true }), new Albums(env, o.ctx).list(actorId),
  ]);
  const data: PhotosStats = { timeline, archive, trash, favourites: favourites.total, albums: { owned: albums.filter((a) => a.role === "owner").length, sharedWithMe: albums.filter((a) => a.role !== "owner").length } };
  return successResponse(data, requestId);
}

/** Search by meaning, people and faces need a model (the AI epic builds them): until then a client is told so, not that it asked wrongly. */
export const FEATURE_OFF_RE = /^\/v1\/organizations\/([^/]+)\/photos\/(?:search\/smart|people(?:\/.*)?|faces(?:\/.*)?)$/;
export const featureOff = (requestId: string): Response => errorResponse("feature_off", "Connect an AI model to use this", 409, requestId);
