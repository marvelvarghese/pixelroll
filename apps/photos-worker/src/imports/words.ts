import { formatOffset, offsetMinutes, type MediaMetadata } from "@saas/media";
import type { Edits } from "../edits.js";

// What a source says about a photo, next to what its file says (PXM-3). A
// person may have corrected a date or named a place over there; that is kept as
// their own changes are here, so reading the file again does not undo it. What
// is the same in both is left to the file, which knows it more exactly.

export interface Said {
  /** When it was taken, epoch ms. */
  takenAt?: number;
  /** The clock there, in minutes east of UTC, where the source knows it. */
  offset?: number;
  place?: { lat: number; lon: number };
  title?: string;
  description?: string;
  /** 1 to 5. */
  rating?: number;
}

const SECOND = 1000;
const OLDEST = Date.UTC(1826, 0);
const near = (a: number, b: number, by: number) => Math.abs(a - b) < by;

/** A moment that a photo can have been taken at. */
export const possible = (t: number, now = Date.now()): boolean => Number.isFinite(t) && t >= OLDEST && t <= now + 86_400_000;

function when(said: Said, file: MediaMetadata | null): Edits {
  const { takenAt: t } = said;
  // A file with no date takes the source's as it comes: nothing in it can undo that.
  if (t === undefined || !possible(t) || file?.takenAt === undefined) return {};
  const own = file.takenAt;
  const clock = file.offsetTimeOriginal === undefined ? null : offsetMinutes(file.offsetTimeOriginal);
  if (near(own, t, SECOND)) return {};
  if (said.offset !== undefined) {
    // The same clock on the wall, in a zone only one of them knows.
    if (near(own + (clock ?? 0) * 60_000, t + said.offset * 60_000, SECOND)) return {};
    return { takenAt: t, tz: formatOffset(said.offset) };
  }
  // The file has only the camera's clock, and the source the true moment: how far they are apart is the zone.
  const apart = Math.floor(own / SECOND) * SECOND - Math.floor(t / SECOND) * SECOND;
  if (clock === null && apart % (15 * 60_000) === 0 && apart >= -12 * 3_600_000 && apart <= 14 * 3_600_000) return { takenAt: t, tz: formatOffset(apart / 60_000) };
  return { takenAt: t, tz: file.offsetTimeOriginal ?? "+00:00" };
}

/** What the source says that the file does not, as changes to keep. */
export function differing(said: Said, file: MediaMetadata | null): Edits {
  const out = when(said, file);
  const { place, rating } = said;
  // Some ten metres: the source may have rounded what the file says.
  if (place && !(file?.gps && near(file.gps.lat, place.lat, 1e-4) && near(file.gps.lon, place.lon, 1e-4))) out.place = place;
  for (const k of ["title", "description"] as const) {
    const v = said[k]?.trim().slice(0, k === "title" ? 1000 : 5000);
    if (v && v !== file?.[k]?.trim()) out[k] = v;
  }
  if (rating !== undefined && Number.isInteger(rating) && rating >= 1 && rating <= 5 && rating !== file?.rating) out.rating = rating;
  return out;
}
