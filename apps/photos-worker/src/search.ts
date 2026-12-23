import type { MapCluster, MapMarker, PhotoPlace, PhotosStats } from "@saas/contracts/photos";
import { Albums, AssetQuery, editingOf, SUGGEST, type AssetFilter, type SuggestField } from "@saas/photos-db";
import { countryName } from "@saas/places";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { badCursor, bodyOf, open, pageResponse, readCursor, type Opened } from "./open.js";

// Finding photos by what is known about them (PXA-11): search, what a search
// box can suggest, the map, places, and how many there are. Only a person's own
// libraries are looked at. Search by meaning, and people, are the AI epic's.
//
//   POST …/photos/search               a filter (below), {order?, by?, limit?, cursor?}
//   GET  …/photos/search/suggestions   ?field=make&prefix=ap
//   GET  …/photos/map/markers          ?box=w,s,e,n&from=&before=
//   GET  …/photos/map/clusters         the same, and zoom=0…20
//   GET  …/photos/places               ?country=NP
//   GET  …/photos/statistics

export const SEARCH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/search$/;
export const SUGGEST_RE = /^\/v1\/organizations\/([^/]+)\/photos\/search\/suggestions$/;
export const MARKERS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/map\/markers$/;
export const CLUSTERS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/map\/clusters$/;
export const PLACES_RE = /^\/v1\/organizations\/([^/]+)\/photos\/places$/;
export const STATS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/statistics$/;

const MARKERS = 20_000;
const CLUSTERS = 500;
const VISIBILITY = ["timeline", "archive", "locked"];
const KINDS = ["image", "video", "raw", "live"];

const libraries = (o: Opened): AssetFilter => ({ userId: o.ctx.actorId, libraryIds: [...o.viewer.libraries.keys()] });

/** A person's filter as ours; a string says what is wrong with it. */
export function readFilter(o: Opened, b: Record<string, unknown>): AssetFilter | string {
  const f: AssetFilter = libraries(o);
  for (const k of ["filename", "make", "model", "lensModel", "city", "state", "country", "tag", "folder"] as const) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== "string" || (b[k] as string).length > 500) return `${k}: text`;
    f[k] = b[k] as string;
  }
  for (const [k, field] of [["takenAfter", "takenFrom"], ["takenBefore", "takenBefore"], ["addedAfter", "addedFrom"], ["addedBefore", "addedBefore"]] as const) {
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
  if (b.trashed !== undefined) {
    if (typeof b.trashed !== "boolean") return "trashed: true or false";
    // Someone who only looks at a library does not go through its bin.
    if (b.trashed) f.trashed = editingOf(o.viewer);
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

export async function handleSearch(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const f = readFilter(o, b);
  if (typeof f === "string") return errorResponse("validation_failed", f, 400, requestId);
  // Without saying otherwise: what is not archived, hidden or locked away.
  if (!f.trashed) f.visibility ??= "timeline";
  const [order, by, limit] = [b.order ?? "desc", b.by ?? "takenAt", b.limit ?? 100];
  if ((order !== "asc" && order !== "desc") || (by !== "takenAt" && by !== "addedAt") || !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 500) return errorResponse("validation_failed", "order: asc or desc; by: takenAt or addedAt; limit: 1 to 500", 400, requestId);
  const after = readCursor(typeof b.cursor === "string" ? b.cursor : null);
  if (after === "bad") return badCursor(requestId);
  const rows = await new AssetQuery(env, o.ctx).page<AssetRow>(f, { order, by: by === "addedAt" ? "created_at" : "taken_at", limit: limit as number, after });
  const last = rows.length === limit ? rows.at(-1)! : null;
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

/** The part of the map, and of time, that is asked about. */
function mapFilter(o: Opened, q: URLSearchParams): AssetFilter | string {
  const f: AssetFilter = { ...libraries(o), visibility: "timeline" };
  const box = q.get("box");
  if (box !== null) {
    const n = box.split(",").map((x) => (x.trim() === "" ? NaN : Number(x)));
    if (n.length !== 4 || n.some((x) => !Number.isFinite(x)) || Math.abs(n[0]!) > 180 || Math.abs(n[2]!) > 180 || Math.abs(n[1]!) > 90 || Math.abs(n[3]!) > 90 || n[1]! > n[3]!) return "box: west,south,east,north in degrees";
    f.box = n as [number, number, number, number];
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
