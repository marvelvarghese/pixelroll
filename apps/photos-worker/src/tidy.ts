import type { PhotoAsset, PhotoCleanup, PhotoTrip, PhotoTripDetail } from "@saas/contracts/photos";
import { tidy, tidyCount, trips, type TidyPhoto, type Trip, type TripPhoto } from "@saas/contracts/photo-tidy";
import { AssetQuery, controlScope, type TidyRow } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { assetIdsOf, bodyOf, open, type Opened } from "./open.js";

// Tidying up, and journeys (PXF-5). Both are worked out when asked for, by the
// rules the phones have too (packages/contracts/src/photo-tidy.ts), from what
// the index knows already: no picture is opened, and none goes to a model. So
// only the same file twice and screenshots are found here; what is blurry or
// nearly the same is found on a phone, which has the pictures. Only the
// person's own photos are looked at. What goes, goes to the trash by the route
// for that (trash.ts).
//
//   GET   …/photos/cleanup
//   POST  …/photos/cleanup:keep                       {assetIds, keep}
//   GET   …/photos/trips
//   GET   …/photos/trips/{YYYY-MM-DD}/{YYYY-MM-DD}    its first and last day
//   POST  …/photos/trips:answer                       {firstDay, lastDay, answered}

export const CLEANUP_RE = /^\/v1\/organizations\/([^/]+)\/photos\/cleanup$/;
export const KEEP_RE = /^\/v1\/organizations\/([^/]+)\/photos\/cleanup:keep$/;
export const TRIPS_RE = /^\/v1\/organizations\/([^/]+)\/photos\/trips$/;
export const TRIP_ANSWER_RE = /^\/v1\/organizations\/([^/]+)\/photos\/trips:answer$/;
export const TRIP_RE = /^\/v1\/organizations\/([^/]+)\/photos\/trips\/(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/;

const DAY = 86_400_000;
/** Looked for, and shown at once. */
const MOST = 5000;
const SHOWN = 300;
/** Photos with a place that are read to find journeys: the newest. */
const PLACED = 100_000;
const PIECE = 20_000;
const OF_A_TRIP = 1000;

const mine = (o: Opened) => ({ userId: o.ctx.actorId, libraryIds: [...o.viewer.libraries.keys()], whose: "mine" as const, visibility: "timeline" as const });
const tidied = (r: TidyRow, kept: boolean): TidyPhoto => ({ key: r.id, takenAt: r.taken_at, width: r.width ?? 0, height: r.height ?? 0, bytes: r.size_bytes, checksum: r.checksum_sha1, kept });

/** In the order they were asked for. */
async function viewsOf(o: Opened, ids: string[]): Promise<PhotoAsset[]> {
  if (ids.length === 0) return [];
  const rows = new Map((await o.s.select<AssetRow>("photos_asset", { id: { in: ids } })).map((r) => [r.id, r]));
  return assetViews(o.s, ids.flatMap((id) => rows.get(id) ?? []), o.viewer);
}

/** Those that somebody can see by a link. */
async function inLinks(env: Env, o: Opened, ids: string[]): Promise<Set<string>> {
  return new Set(ids.length ? (await controlScope(env, o.ctx).select<{ asset_id: string }>("photos_shared_link_asset", { asset_id: { in: ids } }, { columns: ["asset_id"] })).map((r) => r.asset_id) : []);
}

export async function handleCleanup(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const [query, now, libraries] = [new AssetQuery(env, o.ctx), Date.now(), [...o.viewer.libraries.keys()]];
  const [same, shots] = await Promise.all([
    // A library has a file once, so there is a second one only with a second library.
    libraries.length > 1 ? query.sameFiles({ ...mine(o), libraryIds: libraries }, MOST) : [],
    query.screenshots({ ...mine(o), takenBefore: now - 30 * DAY }, MOST),
  ]);
  const linked = await inLinks(env, o, [...same, ...shots].map((r) => r.id));
  // Of two, the one that others have in a library they share stays.
  const members = same.length ? await controlScope(env, o.ctx).select<{ library_id: string; user_id: string }>("photos_library_member", { library_id: { in: libraries } }, { columns: ["library_id", "user_id"] }) : [];
  const shared = new Set(members.filter((m) => m.user_id !== actorId).map((m) => m.library_id));
  const copies = tidy(same.map((r) => tidied(r, r.kept === 1 || linked.has(r.id) || shared.has(r.library_id))), now);
  const taken = new Set(copies.copies.flatMap((g) => [g.best, ...g.others]));
  const rest = tidy(shots.filter((r) => !taken.has(r.id)).map((r) => ({ ...tidied(r, linked.has(r.id)), checksum: null, screenshot: true })), now);
  const groups = copies.copies.slice(0, SHOWN / 2);
  const views = new Map((await viewsOf(o, [...groups.flatMap((g) => [g.best, ...g.others]), ...rest.screenshots.slice(0, SHOWN)])).map((v) => [v.id, v]));
  const body: PhotoCleanup = {
    copies: groups.map((g) => ({ best: views.get(g.best)!, others: g.others.map((id) => views.get(id)!) })),
    screenshots: rest.screenshots.slice(0, SHOWN).map((id) => views.get(id)!),
    count: tidyCount(copies) + tidyCount(rest),
  };
  return successResponse(body, requestId);
}

export async function handleKeep(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const ids = assetIdsOf(b.assetIds);
  if (!ids?.length || typeof b.keep !== "boolean") return errorResponse("validation_failed", "assetIds: 1 to 500 asset ids; keep: true or false", 400, requestId);
  const own = (await o.s.select<{ id: string }>("photos_asset", { id: { in: ids }, owner_id: actorId, ...(o.viewer.scope ? { library_id: { in: [...o.viewer.scope] } } : {}) }, { columns: ["id"] })).map((r) => r.id);
  if (own.length) {
    const gone = o.s.deleteStatement("photos_tidy_keep", { owner_id: actorId, asset_id: { in: own } });
    const at = Date.now();
    await o.s.atomically(b.keep ? [gone, o.s.insertManyStatement("photos_tidy_keep", own.map((id) => ({ owner_id: actorId, asset_id: id, created_at: at })))] : [gone]);
  }
  return successResponse({ changed: own, refused: ids.filter((id) => !own.includes(id)) }, requestId);
}

/** Minutes a zone like "+05:30" is ahead of UTC. */
const ahead = (tz: string | null): number => {
  const m = (tz ?? "").match(/^([+-])(\d\d):(\d\d)$/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
};
const dayAt = (ms: number, tz: string | null): number => Math.floor((ms + ahead(tz) * 60_000) / DAY);
const written = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);
const dayFrom = (s: string): number | null => {
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && written(t / DAY) === s ? t / DAY : null;
};

async function journeys(env: Env, o: Opened): Promise<Trip[]> {
  const query = new AssetQuery(env, o.ctx);
  const all: TripPhoto[] = [];
  for (let after: { takenAt: number; id: string } | undefined; all.length < PLACED; ) {
    const rows = await query.placed(mine(o), PIECE, after);
    for (const r of rows) all.push({ key: r.id, takenAt: r.taken_at, day: dayAt(r.taken_at, r.tz), place: { lat: r.lat, lon: r.lon }, town: r.city, country: r.country });
    if (rows.length < PIECE) break;
    after = { takenAt: rows.at(-1)!.taken_at, id: rows.at(-1)!.id };
  }
  const answered = await o.s.select<{ first_day: number; last_day: number }>("photos_trip_answer", { owner_id: o.ctx.actorId });
  return trips(all, Math.floor(Date.now() / DAY), answered.map((a) => ({ firstDay: a.first_day, lastDay: a.last_day })));
}
/** From the middle of it: the first and the last are of the way there and back. */
const coverOf = (t: Trip): string => t.photos[Math.floor(t.photos.length / 2)]!;
const said = (t: Trip, cover: PhotoAsset): PhotoTrip => ({ firstDay: written(t.firstDay), lastDay: written(t.lastDay), town: t.town, countries: t.countries, count: t.photos.length, cover });

export async function handleTrips(env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const some = (await journeys(env, o)).slice(0, 100);
  const covers = new Map((await viewsOf(o, some.map(coverOf))).map((v) => [v.id, v]));
  return successResponse(some.map((t) => said(t, covers.get(coverOf(t))!)), requestId);
}

export async function handleTrip(env: Env, org: string, first: string, last: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const t = (await journeys(env, o)).find((x) => written(x.firstDay) === first && written(x.lastDay) === last);
  if (!t) return errorResponse("not_found", "No such journey, or it was answered for", 404, requestId);
  const [assets, [cover], ends] = await Promise.all([viewsOf(o, t.photos.slice(0, OF_A_TRIP)), viewsOf(o, [coverOf(t)]), o.s.select<{ taken_at: number }>("photos_asset", { id: { in: [t.photos[0]!, t.photos.at(-1)!] } }, { columns: ["taken_at"] })]);
  const times = ends.map((r) => r.taken_at);
  const unplaced = await new AssetQuery(env, o.ctx).page<AssetRow>({ ...mine(o), hasPlace: false, takenFrom: Math.min(...times), takenBefore: Math.max(...times) + 1 }, { order: "desc", limit: SHOWN });
  const shots = new Set((await new AssetQuery(env, o.ctx).screenshots({ ...mine(o), ids: unplaced.map((r) => r.id) }, SHOWN)).map((r) => r.id));
  const body: PhotoTripDetail = { ...said(t, cover!), assetIds: t.photos, assets, maybe: await assetViews(o.s, unplaced.filter((r) => !shots.has(r.id)), o.viewer) };
  return successResponse(body, requestId);
}

export async function handleTripAnswer(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const [first, last] = [b.firstDay, b.lastDay].map((d) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? dayFrom(d) : null)) as [number | null, number | null];
  if (first === null || last === null || last < first || last - first > 366 || typeof b.answered !== "boolean") return errorResponse("validation_failed", "firstDay, lastDay: YYYY-MM-DD; answered: true or false", 400, requestId);
  const which = { owner_id: actorId, first_day: first, last_day: last };
  await o.s.atomically([o.s.deleteStatement("photos_trip_answer", which), ...(b.answered ? [o.s.insertStatement("photos_trip_answer", { ...which, created_at: Date.now() })] : [])]);
  return successResponse({ firstDay: b.firstDay, lastDay: b.lastDay, answered: b.answered }, requestId);
}
