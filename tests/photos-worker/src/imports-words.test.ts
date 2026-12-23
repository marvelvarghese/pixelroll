import type { MediaMetadata } from "@saas/media";
import { differing } from "@photos-worker/imports/words";

const T = Date.UTC(2020, 4, 5, 10, 0, 0);
const HOUR = 3_600_000;
const file = (m: Partial<MediaMetadata>): MediaMetadata => ({ container: "jpeg", kind: "image", ...m });

describe("what a source says, next to what the file says", () => {
  it.each<[string, Parameters<typeof differing>[0], MediaMetadata | null, unknown]>([
    ["the same moment is the file's to say", { takenAt: T }, file({ takenAt: T + 730, offsetTimeOriginal: "+02:00" }), {}],
    ["the same clock on the wall, in a zone the file leaves out", { takenAt: T, offset: 345 }, file({ takenAt: T + 345 * 60_000 }), {}],
    ["another moment, with the source's zone", { takenAt: T, offset: 345 }, file({ takenAt: T + HOUR, offsetTimeOriginal: "+00:00" }), { takenAt: T, tz: "+05:45" }],
    ["the true moment tells the zone of the camera's clock", { takenAt: T }, file({ takenAt: T + 2 * HOUR }), { takenAt: T, tz: "+02:00" }],
    ["west of Greenwich too", { takenAt: T }, file({ takenAt: T - 8 * HOUR + 400 }), { takenAt: T, tz: "-08:00" }],
    ["too far apart for a zone is a date someone corrected", { takenAt: T }, file({ takenAt: T + 24 * HOUR }), { takenAt: T, tz: "+00:00" }],
    ["corrected, in the zone the file knows", { takenAt: T }, file({ takenAt: T + HOUR, offsetTimeOriginal: "+02:00" }), { takenAt: T, tz: "+02:00" }],
    ["a file with no date has nothing to undo it with", { takenAt: T }, file({}), {}],
    ["nor has one nobody can read", { takenAt: T, description: "x" }, null, { description: "x" }],
    ["a date before there were cameras is no date", { takenAt: Date.UTC(1700, 0) }, file({ takenAt: T }), {}],
    ["a place some metres off is the same", { place: { lat: 27.70001, lon: 85.3 } }, file({ gps: { lat: 27.7, lon: 85.3 } }), {}],
    ["another place is not", { place: { lat: 28, lon: 85.3 } }, file({ gps: { lat: 27.7, lon: 85.3 } }), { place: { lat: 28, lon: 85.3 } }],
    ["words the file has already", { description: " A dog ", rating: 3 }, file({ description: "A dog", rating: 3 }), {}],
    ["words of the source, and stars that are none", { description: "A cat", title: " ", rating: 0 }, file({ description: "A dog" }), { description: "A cat" }],
  ])("%s", (_what, said, own, kept) => {
    expect(differing(said, own)).toEqual(kept);
  });
});
