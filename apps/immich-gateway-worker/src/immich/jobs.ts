import { controlScope } from "@saas/photos-db";
import type { PhotosJobs } from "@saas/contracts/photos";
import { toImmichId } from "@saas/contracts/immich-ids";
import type { AppUser } from "./auth.js";
import { userUuid } from "./auth.js";
import { signedIn } from "./groups.js";
import { bodyOf, ImmichError } from "./http.js";
import { nativeJson, sending } from "./native.js";
import { knownPeople, userWire } from "./people.js";
import { on, type ServerRequest } from "./surface.js";

// What an admin of a server sees of its work and its size (PXK-8).
//
// PixelRoll has one pipeline: it reads a photo's metadata, then makes its
// previews. A photo waiting in it waits for both, so both of Immich's queues
// for that show it; the others are empty, because nothing here has them.

const QUEUES = [
  "thumbnailGeneration", "metadataExtraction", "videoConversion", "faceDetection", "facialRecognition", "smartSearch", "duplicateDetection", "backgroundTask", "storageTemplateMigration", "migration",
  "search", "sidecar", "library", "notifications", "backupDatabase", "ocr", "workflow", "integrityCheck", "editor",
] as const;
const PIPELINE = new Set<string>(["thumbnailGeneration", "metadataExtraction"]);

interface Usage {
  people: { userId: string; photos: number; videos: number; photoBytes: number; videoBytes: number }[];
  pipeline: PhotosJobs["pipeline"];
}
const usageOf = (r: ServerRequest, u: AppUser) => nativeJson<Usage>(r, u, "/photos/server-usage");

const queue = (name: string, p: PhotosJobs["pipeline"]) => ({
  name, isPaused: false, statistics: PIPELINE.has(name) ? { active: p.running, completed: 0, failed: p.failed, delayed: 0, waiting: p.pending, paused: 0 } : { active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0, paused: 0 },
});
const older = (q: ReturnType<typeof queue>) => ({ queueStatus: { isPaused: q.isPaused, isActive: q.statistics.active > 0 }, jobCounts: q.statistics });

function nameIn(r: ServerRequest): string {
  if (!(QUEUES as readonly string[]).includes(r.params.name!)) throw new ImmichError(400, `name: ${QUEUES.join(", ")}`);
  return r.params.name!;
}
const itself = () => new ImmichError(400, "PixelRoll runs its queues itself. They cannot be paused or emptied.");

on("GET", "/jobs", signedIn(async (r, u) => {
  const { pipeline } = await usageOf(r, u);
  return Object.fromEntries(QUEUES.map((n) => [n, older(queue(n, pipeline))]));
}));
on("GET", "/queues", signedIn(async (r, u) => {
  const { pipeline } = await usageOf(r, u);
  return QUEUES.map((n) => queue(n, pipeline));
}));
on("GET", "/queues/{name}", signedIn(async (r, u) => queue(nameIn(r), (await usageOf(r, u)).pipeline)));

on("PUT", "/jobs/{name}", signedIn(async (r, u) => {
  const name = nameIn(r);
  const { command } = await bodyOf(r.request);
  if (command === "start") {
    // What failed, or stopped, among this person's own photos is tried again.
    if (!PIPELINE.has(name)) throw new ImmichError(400, `Invalid job name: ${name}`);
    await nativeJson(r, u, "/photos/jobs:retry", sending("POST", {}));
  } else if (command !== "resume") throw itself();
  return older(queue(name, (await usageOf(r, u)).pipeline));
}));
on("PUT", "/queues/{name}", signedIn(async (r, u) => {
  const name = nameIn(r);
  if ((await bodyOf(r.request)).isPaused === true) throw itself();
  return queue(name, (await usageOf(r, u)).pipeline);
}));
on("DELETE", "/queues/{name}/jobs", signedIn(() => {
  throw itself();
}));
on("POST", "/jobs", signedIn(() => {
  throw itself();
}));

/** Those that failed, of this person's own photos: whose the others are is not an admin's to see. */
on("GET", "/queues/{name}/jobs", signedIn(async (r, u) => {
  const status = r.url.searchParams.getAll("status");
  if (nameIn(r) !== "metadataExtraction" || (status.length && !status.includes("failed"))) return [];
  const { failures } = await nativeJson<PhotosJobs>(r, u, "/photos/jobs");
  return failures.map((f) => ({ id: toImmichId(f.assetId), name: "AssetExtractMetadata", data: { id: toImmichId(f.assetId), reason: f.reason }, timestamp: Date.parse(f.at) }));
}));

on("GET", "/server/statistics", signedIn(async (r, u) => {
  const [{ people }, known] = await Promise.all([usageOf(r, u), knownPeople(r)]);
  const by = new Map(people.map((p) => [p.userId, p]));
  const usageByUser = [...new Set([...known.keys(), ...by.keys()])].map((id) => {
    const p = by.get(id);
    const [usagePhotos, usageVideos] = [p?.photoBytes ?? 0, p?.videoBytes ?? 0];
    return { userId: userUuid(id), userName: userWire(id, known.get(id)).name, photos: p?.photos ?? 0, videos: p?.videos ?? 0, usage: usagePhotos + usageVideos, usagePhotos, usageVideos, quotaSizeInBytes: null };
  });
  const sum = (k: "photos" | "videos" | "usage" | "usagePhotos" | "usageVideos") => usageByUser.reduce((n, x) => n + x[k], 0);
  return { photos: sum("photos"), videos: sum("videos"), usage: sum("usage"), usagePhotos: sum("usagePhotos"), usageVideos: sum("usageVideos"), usageByUser };
}));

const TIB = 1024 ** 4;
/** "12.3 GiB" */
export function size(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let [n, i] = [bytes, 0];
  for (; n >= 1024 && i < units.length - 1; i++) n /= 1024;
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}

/** The storage behind the server is its owner's own: what their connections hold, copies aside. */
on("GET", "/server/storage", signedIn(async (r) => {
  const all = await controlScope(r.env, r.ctx).select<{ role: string; cap_bytes: number | null; quota_used: number | null; quota_total: number | null }>("storage_connection", { state: "active" }, { columns: ["role", "cap_bytes", "quota_used", "quota_total"] });
  let [used, total] = [0, 0];
  for (const c of all.filter((x) => x.role !== "backup")) {
    const has = c.quota_used ?? 0;
    const most = Math.min(c.quota_total ?? Infinity, c.cap_bytes ?? Infinity);
    used += has;
    // One that names no limit has room.
    total += Math.max(has, Number.isFinite(most) ? most : has + TIB);
  }
  const free = total - used;
  return { diskAvailable: size(free), diskAvailableRaw: free, diskSize: size(total), diskSizeRaw: total, diskUsagePercentage: total ? Number(((used / total) * 100).toFixed(2)) : 0, diskUse: size(used), diskUseRaw: used };
}));
