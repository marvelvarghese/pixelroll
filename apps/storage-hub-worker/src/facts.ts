import type { AssetFacts } from "@saas/placement";

// What rules ask about a photo, from its row and from an upload's request.

export interface AssetRow {
  id: string;
  library_id: string;
  owner_id: string;
  kind: "image" | "video" | "raw" | "live";
  mime: string;
  size_bytes: number;
  taken_at: number;
  favourite: number;
  trashed_at: number | null;
  checksum_sha1: string;
  replica_state: string;
}
export const ASSET_COLUMNS = ["id", "library_id", "owner_id", "kind", "mime", "size_bytes", "taken_at", "favourite", "trashed_at", "checksum_sha1", "replica_state"];

export const factsOf = (a: Pick<AssetRow, "kind" | "mime" | "size_bytes" | "taken_at" | "owner_id" | "favourite">, albumIds: readonly string[] = []): AssetFacts => ({ kind: a.kind, mime: a.mime, sizeBytes: a.size_bytes, takenAt: a.taken_at, ownerId: a.owner_id, favourite: a.favourite === 1, albumIds });

const KINDS = ["image", "video", "raw", "live"];

/** From photos-worker, which knows the photo before it has a row. Without them the photo goes by role. */
export function readFacts(given: string | null, bytes: number): { libraryId: string; facts: AssetFacts } | null {
  let f: Record<string, unknown>;
  try {
    f = JSON.parse(given ?? "null") as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!f || typeof f !== "object" || typeof f.libraryId !== "string" || typeof f.mime !== "string" || typeof f.ownerId !== "string" || !KINDS.includes(f.kind as string)) return null;
  const albumIds = Array.isArray(f.albumIds) ? f.albumIds.filter((a) => typeof a === "string") : [];
  return { libraryId: f.libraryId, facts: { kind: f.kind as AssetFacts["kind"], mime: f.mime, sizeBytes: bytes, takenAt: Number(f.takenAt) || Date.now(), ownerId: f.ownerId, favourite: f.favourite === true, albumIds } };
}
