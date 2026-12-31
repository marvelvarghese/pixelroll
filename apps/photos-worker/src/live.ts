import { bucketOf, newId, type IndexScope } from "@saas/photos-db";

// Live photos (PXA-5). An iPhone sends two files, a still and a short video,
// with one id in both. They become one item: the still is `live`, the video is
// hidden behind it. The two pipelines run at the same time, so whichever
// commits second finds the first; when both look at once, both write the same.
// (Google's and Samsung's motion photos are one file; the pipeline notes where
// in it the video is.)

interface Half {
  id: string;
  library_id: string;
  owner_id: string;
  kind: string;
  mime: string;
  taken_at: number;
}

const COLUMNS = { columns: ["id", "library_id", "owner_id", "kind", "mime", "taken_at"] };

/** Joins an asset with its other half, if that is here. Returns the still's id. */
export async function pairLivePhoto(s: IndexScope, assetId: string, now = Date.now()): Promise<string | null> {
  const me = await s.first<Half>("photos_asset", { id: assetId }, COLUMNS);
  const mine = await s.first<{ content_id: string | null; motion_asset_id: string | null }>("photos_asset_media", { asset_id: assetId });
  if (!me || !mine?.content_id || mine.motion_asset_id) return null;
  // The picture of an edited live photo says it is one too. It has no moving half.
  if (await s.first("photos_picture_edit", { picture_id: assetId }, { columns: ["asset_id"] })) return null;
  const same = await s.select<{ asset_id: string; motion_asset_id: string | null }>("photos_asset_media", { library_id: me.library_id, content_id: mine.content_id, asset_id: { not: assetId } }, { limit: 50 });
  const video = me.mime.startsWith("video/");
  // One person's two files: someone else's upload of the same photo is theirs.
  const others = (await s.select<Half>("photos_asset", { id: { in: same.map((o) => o.asset_id) }, owner_id: me.owner_id, trashed_at: null }, { ...COLUMNS, orderBy: [["id", "asc"]] })).filter((o) => o.mime.startsWith("video/") !== video);
  const other = others.find((o) => (video ? !same.find((x) => x.asset_id === o.id)?.motion_asset_id : true));
  if (!other) return null;
  const [still, clip] = video ? [other, me] : [me, other];
  await joinLivePhoto(s, still, clip, now);
  return still.id;
}

/** Makes `clip` the moving half of `still`. Safe to run twice. */
export async function joinLivePhoto(s: IndexScope, still: Half, clip: Half, now = Date.now()): Promise<void> {
  const locked = (await s.first<{ visibility: string }>("photos_asset", { id: still.id }, { columns: ["visibility"] }))?.visibility === "locked";
  await s.atomically(joining(s, still, clip, locked, now));
}

/** The same as statements, for a still that is written in the same batch. */
export function joining(s: IndexScope, still: Pick<Half, "id" | "library_id" | "kind">, clip: Pick<Half, "id" | "library_id" | "taken_at">, locked: boolean, now: number): D1PreparedStatement[] {
  const changed = (id: string) => s.insertStatement("photos_change", { id: newId("chg", now), library_id: still.library_id, entity: "asset", entity_id: id, op: "upsert", at: now });
  return [
    s.updateStatement("photos_asset", { id: still.id }, { ...(still.kind === "raw" ? {} : { kind: "live" }), updated_at: now }),
    // Hidden from every list; locked away with its still, if that is.
    s.updateStatement("photos_asset", { id: clip.id }, { visibility: locked ? "locked" : "hidden", updated_at: now }),
    s.upsertStatement("photos_asset_media", ["asset_id"], { asset_id: still.id, library_id: still.library_id, motion_asset_id: clip.id }),
    s.bucketRecount(clip.library_id, bucketOf(clip.taken_at)),
    changed(still.id),
    changed(clip.id),
  ];
}
