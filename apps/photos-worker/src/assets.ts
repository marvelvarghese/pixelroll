import type { PhotoAsset, PhotoAssetDetail } from "@saas/contracts/photos";
import { isVideoType } from "@saas/media";
import type { IndexScope, Viewer } from "@saas/photos-db";
import { mediaOf, type MediaRow } from "./media.js";
import { iso } from "./open.js";
import type { Served } from "./serve.js";

// Assets as the API shows them, and the files behind their parts.

export interface AssetRow {
  id: string; library_id: string; owner_id: string; kind: PhotoAsset["kind"]; mime: string; size_bytes: number; original_name: string | null;
  taken_at: number; width: number | null; height: number | null; duration_ms: number | null; favourite: number; archived: number;
  trashed_at: number | null; replica_state: PhotoAsset["replicaState"]; pipeline_state: string; visibility: string; tz: string | null; exif: string | null;
  geo_lat: number | null; geo_lon: number | null; created_at: number; checksum_sha1: string;
}

export function assetWire(r: AssetRow, copies: { verified: number; wanted: number }, media?: MediaRow): PhotoAsset {
  return {
    id: r.id, libraryId: r.library_id, ownerId: r.owner_id, kind: r.kind, mime: r.mime, sizeBytes: r.size_bytes, originalName: r.original_name,
    takenAt: iso(r.taken_at), width: r.width, height: r.height, durationMs: r.duration_ms, favourite: r.favourite === 1, archived: r.archived === 1,
    trashedAt: r.trashed_at ? iso(r.trashed_at) : null, replicaState: r.replica_state, copies, createdAt: iso(r.created_at),
    thumbnail: r.pipeline_state === "failed" ? "icon" : r.pipeline_state === "done" ? (media?.still ?? "ready") : "pending",
    playback: isVideoType(r.mime) ? (media?.playback ?? "original") : null,
    motion: Boolean(media?.motion_asset_id || media?.motion_length),
  };
}

export function detailWire(r: AssetRow, media: MediaRow | undefined): PhotoAssetDetail["details"] {
  const { gps, dateTimeOriginal, offsetTimeOriginal, ...exif } = (r.exif ? JSON.parse(r.exif) : {}) as Record<string, unknown> & { gps?: { alt?: number }; dateTimeOriginal?: string; offsetTimeOriginal?: string };
  return {
    ...exif,
    localTime: dateTimeOriginal ?? null,
    timeZone: r.tz ?? offsetTimeOriginal ?? null,
    place: r.geo_lat !== null && r.geo_lon !== null ? { lat: r.geo_lat, lon: r.geo_lon, altitude: gps?.alt ?? null } : null,
    motionAssetId: media?.motion_asset_id ?? null,
    iconReason: media?.still === "icon" ? media.reason : null,
  };
}

export async function copiesOf(s: IndexScope, assetIds: string[]): Promise<Map<string, { verified: number; wanted: number }>> {
  const out = new Map(assetIds.map((id) => [id, { verified: 0, wanted: 0 }]));
  if (assetIds.length === 0) return out;
  const reps = await s.select<{ asset_id: string; state: string }>(
    "photos_replica",
    { asset_id: { in: assetIds }, state: { not: "trashed" } },
    { columns: ["asset_id", "state"] },
  );
  for (const r of reps) {
    const c = out.get(r.asset_id)!;
    c.wanted++;
    if (r.state === "ok") c.verified++;
  }
  return out;
}

/**
 * Assets as the API shows them, in the order given. To someone who sees a photo
 * through an album or a partner, whether it is a favourite is not said: that is
 * for the people whose library it is in.
 */
export async function assetViews(s: IndexScope, rows: AssetRow[], viewer?: Viewer): Promise<PhotoAsset[]> {
  const ids = rows.map((r) => r.id);
  const [copies, media] = await Promise.all([copiesOf(s, ids), mediaOf(s, ids)]);
  const theirs = (r: AssetRow) => !viewer || r.owner_id === viewer.userId || viewer.libraries.has(r.library_id);
  return rows.map((r) => ({ ...assetWire(r, copies.get(r.id)!, media.get(r.id)), ...(theirs(r) ? {} : { favourite: false }) }));
}

export type AssetPart = "thumbnail" | "preview" | "original" | "playback" | "motion";

/**
 * The file behind one of an asset's parts; a string says why there is none.
 * With `madeOnly`, never the original nor a piece of it, which say where and
 * when they were taken: only what the pipeline made, which does not.
 */
export async function partOf(s: IndexScope, row: AssetRow, media: MediaRow | undefined, part: AssetPart, madeOnly = false): Promise<Served | "icon" | "not_ready" | "not_found"> {
  const at = async (where: Record<string, string>) => (await s.select<{ connection_id: string; path: string }>("photos_replica", { ...where, state: "ok" }, { columns: ["connection_id", "path"] })).map((r) => ({ connectionId: r.connection_id, path: r.path }));
  const original = async (r: AssetRow): Promise<Served> => ({ replicas: await at({ asset_id: r.id }), type: r.mime, size: r.size_bytes, filename: r.original_name });
  const made = async (id: string, kind: string): Promise<Served | null> => {
    const d = await s.first<{ id: string; mime: string; size_bytes: number }>("photos_derivative", { asset_id: id, kind });
    return d && { replicas: await at({ derivative_id: d.id }), type: d.mime, size: d.size_bytes };
  };
  if (part === "original") return madeOnly ? "not_found" : original(row);
  if (part === "playback") return isVideoType(row.mime) ? ((await made(row.id, "video_preview")) ?? (madeOnly ? "not_found" : original(row))) : "not_found";
  if (part === "motion") {
    if (media?.motion_asset_id) {
      const clip = await s.first<AssetRow>("photos_asset", { id: media.motion_asset_id });
      return clip ? ((await made(clip.id, "video_preview")) ?? (madeOnly ? "not_found" : original(clip))) : "not_found";
    }
    if (madeOnly) return "not_found";
    if (!media?.motion_length) return "not_found";
    return { replicas: await at({ asset_id: row.id }), type: "video/mp4", size: media.motion_length, offset: media.motion_offset! };
  }
  const still = await made(row.id, part === "thumbnail" ? "thumb" : "preview");
  return still ?? (media?.still === "icon" || row.pipeline_state === "failed" ? "icon" : "not_ready");
}
