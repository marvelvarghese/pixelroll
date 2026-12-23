import type { IndexScope } from "@saas/photos-db";

/** What the pipeline made of an asset (`photos_asset_media`). */
export interface MediaRow {
  asset_id: string;
  still: "ready" | "icon" | null;
  playback: "preview" | "original" | null;
  motion_asset_id: string | null;
  motion_offset: number | null;
  motion_length: number | null;
  reason: string | null;
}

/** For each asset the pipeline has finished, or that has a moving half. */
export async function mediaOf(s: IndexScope, assetIds: string[]): Promise<Map<string, MediaRow>> {
  if (assetIds.length === 0) return new Map();
  const rows = await s.select<MediaRow>("photos_asset_media", { asset_id: { in: assetIds } }, { columns: ["asset_id", "still", "playback", "motion_asset_id", "motion_offset", "motion_length", "reason"] });
  return new Map(rows.map((r) => [r.asset_id, r]));
}
