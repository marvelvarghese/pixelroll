import { offsetMinutes, type MediaMetadata } from "@saas/media";
import { aiPeople, bucketOf, editableAssets, type IndexScope } from "@saas/photos-db";
import { nearestPlace } from "@saas/places";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { mediaOf } from "./media.js";
import { assetIdsOf, bodyOf, open } from "./open.js";
import { photosOfPictures, pictureIdsOf } from "./picture-edits.js";
import { askKeeper, recheck } from "./placement.js";
import { assetChanges } from "./tags.js";

// Changing photos (PXA-12): favourite, archive and lock, and what the file got
// wrong or left out: when, where, a title, words, stars.
//
//   POST …/photos/assets:update   {assetIds, favourite?, visibility?, takenAt?, place?, title?, description?, rating?}
//
// A file's own words stay in the file. What a person says is kept apart
// (`photos_asset_edit`) and laid over them, so that reading the file again
// (jobs:retry) does not undo it.

export const UPDATE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets:update$/;
/** Changes to a file's words are made one photo at a time, so fewer at once. */
const MOST_WORDS = 100;

/** What a person changed; null takes a thing away, undefined leaves it to the file. */
export interface Edits {
  takenAt?: number;
  tz?: string;
  place?: { lat: number; lon: number } | null;
  title?: string | null;
  description?: string | null;
  rating?: number | null;
}

const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** The words of a request, checked; a string says what is wrong. */
function readEdits(b: Record<string, unknown>): Edits | string {
  const e: Edits = {};
  if (b.takenAt !== undefined) {
    const m = typeof b.takenAt === "string" ? TIME_RE.exec(b.takenAt) : null;
    const t = m ? Date.parse(b.takenAt as string) : NaN;
    const tz = m?.[1] === "Z" ? "+00:00" : m?.[1];
    if (!Number.isFinite(t) || !tz || offsetMinutes(tz) === null || t < Date.UTC(1826, 0) || t > Date.now() + 86_400_000) return "takenAt: an ISO time with its offset, e.g. 2023-05-01T10:00:00+05:30";
    Object.assign(e, { takenAt: t, tz });
  }
  if (b.place !== undefined) {
    const p = b.place as { lat?: unknown; lon?: unknown } | null;
    if (p !== null && !(typeof p === "object" && typeof p.lat === "number" && typeof p.lon === "number" && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)) return "place: {lat, lon} in degrees, or null for none";
    e.place = p && { lat: p.lat as number, lon: p.lon as number };
  }
  for (const [k, most] of [["title", 1000], ["description", 5000]] as const) {
    if (b[k] === undefined) continue;
    if (b[k] !== null && (typeof b[k] !== "string" || (b[k] as string).length > most)) return `${k}: up to ${most} characters, or null`;
    e[k] = (b[k] as string | null)?.trim() || null;
  }
  if (b.rating !== undefined) {
    if (b.rating !== null && !(Number.isInteger(b.rating) && (b.rating as number) >= 1 && (b.rating as number) <= 5)) return "rating: 1 to 5, or null";
    e.rating = b.rating as number | null;
  }
  return e;
}

/** `exif` with a person's words laid over it. */
export function withEdits(exif: Record<string, unknown>, e: Edits): Record<string, unknown> {
  const out = { ...exif };
  for (const k of ["title", "description", "rating"] as const) {
    if (e[k] === undefined) continue;
    if (e[k] === null) delete out[k];
    else out[k] = e[k];
  }
  return out;
}

export async function editsOf(s: IndexScope, assetIds: string[]): Promise<Map<string, Edits>> {
  const rows = await s.select<{ asset_id: string; edits: string }>("photos_asset_edit", { asset_id: { in: assetIds } });
  return new Map(rows.map((r) => [r.asset_id, JSON.parse(r.edits) as Edits]));
}

/** The town for a place, as a row to write; or its row to delete. */
export async function placing(s: IndexScope, assetId: string, libraryId: string, at: { lat: number; lon: number } | null | undefined): Promise<D1PreparedStatement> {
  const town = at ? await nearestPlace(at.lat, at.lon) : null;
  return town ? s.upsertStatement("photos_asset_place", ["asset_id"], { asset_id: assetId, library_id: libraryId, ...town }) : s.deleteStatement("photos_asset_place", { asset_id: assetId });
}

export async function handleUpdate(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const bad = (what: string) => errorResponse("validation_failed", what, 400, requestId);
  const assetIds = assetIdsOf(b.assetIds);
  if (!assetIds?.length) return bad("assetIds: 1 to 500 asset ids");
  if (b.favourite !== undefined && typeof b.favourite !== "boolean") return bad("favourite: true or false");
  if (b.visibility !== undefined && b.visibility !== "timeline" && b.visibility !== "archive" && b.visibility !== "locked") return bad("visibility: timeline, archive or locked");
  const edits = readEdits(b);
  if (typeof edits === "string") return bad(edits);
  const words = Object.keys(edits).length > 0;
  if (words && assetIds.length > MOST_WORDS) return bad(`takenAt, place, title, description and rating: up to ${MOST_WORDS} photos at once`);
  if (!words && b.favourite === undefined && b.visibility === undefined) return bad("nothing to change");

  const rows = await editableAssets<AssetRow>(env, o.ctx, o.viewer, assetIds);
  // A photo is its owner's to lock away, and to bring back.
  const touched = b.visibility === "locked" ? rows.filter((r) => r.owner_id === actorId) : rows;
  const refused = assetIds.filter((id) => !touched.some((r) => r.id === id));
  if (touched.length === 0) return successResponse({ assets: [], refused }, requestId);

  const { s } = o;
  const now = Date.now();
  const ids = { in: touched.map((r) => r.id) };
  const months = new Set<string>();
  const month = (r: AssetRow, at = r.taken_at) => months.add(`${r.library_id} ${bucketOf(at)}`);
  const stmts: D1PreparedStatement[] = [];
  const changed: { id: string; library_id: string }[] = [...touched];
  if (b.favourite !== undefined || b.visibility !== undefined) {
    // The moving half of a live photo, or the picture of an edited one, is never shown by itself, whatever is asked.
    const halves = new Set([...(await s.select<{ motion_asset_id: string }>("photos_asset_media", { motion_asset_id: ids }, { columns: ["motion_asset_id"] })).map((m) => m.motion_asset_id), ...(await photosOfPictures(s, ids.in)).keys()]);
    const showable = { in: touched.filter((r) => !halves.has(r.id)).map((r) => r.id) };
    if (b.favourite !== undefined) stmts.push(s.updateStatement("photos_asset", { id: ids }, { favourite: b.favourite ? 1 : 0, updated_at: now }));
    if (b.visibility !== undefined) {
      stmts.push(s.updateStatement("photos_asset", { id: showable }, { visibility: b.visibility, archived: b.visibility === "archive" ? 1 : 0, updated_at: now }));
      // Its video and its edited picture are locked with it, or anyone in the library could still see them.
      const clips = [...[...(await mediaOf(s, showable.in)).values()].map((m) => m.motion_asset_id).filter((c) => c !== null), ...(await pictureIdsOf(s, showable.in))];
      if (clips.length) {
        stmts.push(s.updateStatement("photos_asset", { id: { in: clips } }, { visibility: b.visibility === "locked" ? "locked" : "hidden", updated_at: now }));
        changed.push(...(await s.select<{ id: string; library_id: string }>("photos_asset", { id: { in: clips } }, { columns: ["id", "library_id"] })));
      }
      const locking = touched.filter((r) => (r.visibility === "locked") !== (b.visibility === "locked"));
      if (locking.length) stmts.push(...aiPeople(env, o.ctx).lockingStatements(locking.map((r) => r.id), now));
      for (const r of touched) month(r);
    }
  }
  if (words) {
    const before = await editsOf(s, ids.in);
    for (const r of touched) {
      const { takenAt, tz, place } = edits;
      const exif = withEdits(r.exif ? (JSON.parse(r.exif) as Record<string, unknown>) : {}, edits);
      const patch: Record<string, string | number | null> = { exif: JSON.stringify(exif), updated_at: now };
      if (takenAt !== undefined) {
        Object.assign(patch, { taken_at: takenAt, tz: tz! });
        month(r);
        month(r, takenAt);
      }
      if (place !== undefined) {
        Object.assign(patch, { geo_lat: place?.lat ?? null, geo_lon: place?.lon ?? null });
        stmts.push(await placing(s, r.id, r.library_id, place));
      }
      stmts.push(
        s.updateStatement("photos_asset", { id: r.id }, patch),
        s.upsertStatement("photos_asset_edit", ["asset_id"], { asset_id: r.id, edits: JSON.stringify({ ...before.get(r.id), ...edits }), updated_by: actorId, updated_at: now }),
      );
    }
  }
  for (const m of months) stmts.push(s.bucketRecount(...(m.split(" ") as [string, string])));
  stmts.push(...assetChanges(s, changed, now));
  // A favourite, or a photo that turns out to be older, may be under another rule.
  const again = b.favourite !== undefined || edits.takenAt !== undefined ? await recheck(env, o.ctx, s, touched, now) : [];
  await s.atomically([...stmts, ...again]);
  if (again.length) await askKeeper(env, o.ctx, requestId);
  const after = await editableAssets<AssetRow>(env, o.ctx, o.viewer, ids.in);
  return successResponse({ assets: await assetViews(s, after, o.viewer), refused }, requestId);
}

/** What a person said, over what the file says, as columns to write: for the pipeline. */
export function overlay(e: Edits | undefined, meta: MediaMetadata | null): { takenAt?: number; tz?: string; gps: { lat: number; lon: number } | null | undefined } {
  const takenAt = e?.takenAt ?? meta?.takenAt;
  const tz = e?.tz ?? meta?.offsetTimeOriginal;
  return { ...(takenAt === undefined ? {} : { takenAt }), ...(tz === undefined ? {} : { tz }), gps: e?.place === undefined ? meta?.gps : e.place };
}
