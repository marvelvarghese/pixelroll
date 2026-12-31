import type { PhotoAsset, PhotoAssetDetail, PhotoReplica } from "@saas/contracts/photos";
import type { RepairReason } from "@saas/contracts/placement";
import { extensionOf, isVideoType, offsetMinutes } from "@saas/media";
import type { IndexScope, Viewer } from "@saas/photos-db";
import { mediaOf, ofOldFile, type MediaRow } from "./media.js";
import { iso } from "./open.js";
import { pictureEditsOf } from "./picture-edits.js";
import type { Served } from "./serve.js";
import type { Sources } from "./storage-client.js";

// Assets as the API shows them, and the files behind their parts.

export interface AssetRow {
  id: string; library_id: string; owner_id: string; kind: PhotoAsset["kind"]; mime: string; size_bytes: number; original_name: string | null;
  taken_at: number; width: number | null; height: number | null; duration_ms: number | null; favourite: number; archived: number;
  trashed_at: number | null; replica_state: PhotoAsset["replicaState"]; pipeline_state: string; visibility: string; tz: string | null; exif: string | null;
  geo_lat: number | null; geo_lon: number | null; created_at: number; checksum_sha1: string;
}

export function assetWire(r: AssetRow, copies: PhotoAsset["copies"], media?: MediaRow): PhotoAsset {
  return {
    id: r.id, libraryId: r.library_id, ownerId: r.owner_id, kind: r.kind, mime: r.mime, sizeBytes: r.size_bytes, checksum: r.checksum_sha1, originalName: r.original_name,
    takenAt: iso(r.taken_at), width: r.width, height: r.height, durationMs: r.duration_ms, favourite: r.favourite === 1, archived: r.archived === 1,
    visibility: r.visibility as PhotoAsset["visibility"], trashedAt: r.trashed_at ? iso(r.trashed_at) : null, replicaState: r.replica_state, copies, createdAt: iso(r.created_at),
    thumbnail: r.pipeline_state === "failed" ? "icon" : r.pipeline_state === "done" ? (media?.still ?? "ready") : "pending",
    playback: isVideoType(r.mime) ? (media?.playback ?? "original") : null,
    motion: Boolean(media?.motion_asset_id || media?.motion_length),
    stack: null,
  };
}

/** An asset's camera, words and place. Its tags, folder, edits and copies are for the people whose library it is in. */
export async function detailOf(s: IndexScope, r: AssetRow, media: MediaRow | undefined, viewer: Viewer): Promise<PhotoAssetDetail["details"]> {
  const { gps, dateTimeOriginal, offsetTimeOriginal, ...exif } = (r.exif ? JSON.parse(r.exif) : {}) as Record<string, unknown> & { gps?: { alt?: number }; dateTimeOriginal?: string; offsetTimeOriginal?: string };
  const theirs = r.owner_id === viewer.userId || viewer.libraries.has(r.library_id);
  const at = { asset_id: r.id };
  const [town, on, folder, edit, copies] = await Promise.all([
    s.first<{ city: string; state: string | null; country: string }>("photos_asset_place", at),
    s.select<{ tag_id: string }>("photos_asset_tag", at, { columns: ["tag_id"] }),
    theirs ? s.first<{ folder: string }>("photos_asset_folder", at) : null,
    theirs ? s.first<{ edits: string }>("photos_asset_edit", at) : null,
    theirs
      ? s.select<{ connection_id: string; state: PhotoReplica["state"]; verified_at: number | null; size_bytes: number }>("photos_replica", { ...at, state: { not: "trashed" } }, { columns: ["connection_id", "state", "verified_at", "size_bytes"], orderBy: [["created_at", "asc"], ["id", "asc"]] })
      : null,
  ]);
  const tags = on.length ? await s.select<{ id: string; name: string }>("photos_tag", { id: { in: on.map((t) => t.tag_id) }, owner_id: viewer.userId }, { columns: ["id", "name"], orderBy: [["name", "asc"]] }) : [];
  const edited = edit ? (JSON.parse(edit.edits) as Record<string, unknown>) : {};
  return {
    ...exif,
    // The clock where it was taken: as the camera wrote it, or as a person corrected it.
    localTime: edited.takenAt === undefined ? (dateTimeOriginal ?? null) : new Date(r.taken_at + (offsetMinutes(r.tz ?? "") ?? 0) * 60_000).toISOString().slice(0, 19),
    timeZone: r.tz ?? offsetTimeOriginal ?? null,
    place: r.geo_lat !== null && r.geo_lon !== null ? { lat: r.geo_lat, lon: r.geo_lon, altitude: edited.place === undefined ? (gps?.alt ?? null) : null, city: town?.city ?? null, state: town?.state ?? null, country: town?.country ?? null } : null,
    tags,
    folder: folder?.folder ?? null,
    edited: Object.keys(edited).filter((k) => k !== "tz"),
    motionAssetId: theirs ? (media?.motion_asset_id ?? null) : null,
    iconReason: media?.still === "icon" ? media.reason : null,
    replicas: copies && copies.map((c) => ({ connectionId: c.connection_id, state: c.state, verifiedAt: c.verified_at === null ? null : iso(c.verified_at), sizeBytes: c.size_bytes })),
  };
}

/**
 * How many copies each photo has, and how many it should have. What it should
 * have is its policy's business (storage-hub-worker), which leaves a row in the
 * repair queue for each photo that is short; without one, a copy that is known
 * to be bad is one it should have.
 */
/** Where these photos' own files can be read: their copies, and for one that is kept as shards, those. */
export async function sourcesOf(s: IndexScope, assetIds: string[]): Promise<Map<string, Sources>> {
  const of = { asset_id: { in: assetIds } };
  const [copies, cuts, shards] = await Promise.all([
    s.select<{ asset_id: string; connection_id: string; path: string }>("photos_replica", { ...of, state: "ok" }, { columns: ["asset_id", "connection_id", "path"] }),
    s.select<{ asset_id: string; k: number; m: number; size_bytes: number; sha256: string }>("photos_erasure", of, { columns: ["asset_id", "k", "m", "size_bytes", "sha256"] }),
    s.select<{ asset_id: string; connection_id: string; path: string; shard_index: number }>("photos_shard", { ...of, state: "ok" }, { columns: ["asset_id", "connection_id", "path", "shard_index"] }),
  ]);
  const cut = new Map(cuts.map((c) => [c.asset_id, c]));
  return new Map(
    assetIds.map((id) => {
      const c = cut.get(id);
      const pieces = shards.filter((h) => h.asset_id === id).map((h) => ({ connectionId: h.connection_id, path: h.path, index: h.shard_index }));
      return [id, { replicas: copies.filter((x) => x.asset_id === id).map((x) => ({ connectionId: x.connection_id, path: x.path })), ...(c && new Set(pieces.map((p) => p.index)).size >= c.k ? { shards: { k: c.k, m: c.m, sizeBytes: c.size_bytes, sha256: c.sha256, pieces } } : {}) }];
    }),
  );
}

export async function copiesOf(s: IndexScope, assetIds: string[]): Promise<Map<string, PhotoAsset["copies"]>> {
  if (assetIds.length === 0) return new Map();
  const [reps, short, cuts, shards] = await Promise.all([
    s.select<{ asset_id: string; state: string; locked_until: number | null }>("photos_replica", { asset_id: { in: assetIds }, state: { in: ["ok", "suspect", "missing"] } }, { columns: ["asset_id", "state", "locked_until"] }),
    s.select<{ asset_id: string; missing: number; reason: RepairReason }>("photos_repair", { asset_id: { in: assetIds }, missing: { gt: 0 } }, { columns: ["asset_id", "missing", "reason"] }),
    s.select<{ asset_id: string; k: number; m: number }>("photos_erasure", { asset_id: { in: assetIds } }, { columns: ["asset_id", "k", "m"] }),
    s.select<{ asset_id: string; shard_index: number }>("photos_shard", { asset_id: { in: assetIds }, state: "ok" }, { columns: ["asset_id", "shard_index"] }),
  ]);
  const cut = new Map(cuts.map((c) => [c.asset_id, { held: new Set(shards.filter((h) => h.asset_id === c.asset_id).map((h) => h.shard_index)).size, wanted: c.k + c.m, needed: c.k }]));
  const why = new Map(short.map((r) => [r.asset_id, r]));
  const out = new Map(assetIds.map((id) => [id, { ok: 0, bad: 0, locked: 0 }]));
  for (const r of reps) {
    const o = out.get(r.asset_id)!;
    o[r.state === "ok" ? "ok" : "bad"]++;
    if (r.state === "ok") o.locked = Math.max(o.locked, r.locked_until ?? 0);
  }
  // Enough shards are the photo once more.
  for (const [id, c] of cut) if (c.held >= c.needed) out.get(id)!.ok++;
  const now = Date.now();
  return new Map([...out].map(([id, { ok, bad, locked }]) => [id, { ...(why.has(id) ? { verified: ok, wanted: ok + why.get(id)!.missing, reason: why.get(id)!.reason } : { verified: ok, wanted: ok + bad }), ...(locked > now ? { lockedUntil: new Date(locked).toISOString() } : {}), ...(cut.get(id)?.held ? { shards: cut.get(id)! } : {}) }]));
}

async function sealedOf(s: IndexScope, assetIds: string[]): Promise<Map<string, NonNullable<PhotoAsset["encrypted"]>>> {
  const rows = assetIds.length ? await s.select<{ asset_id: string; key_id: string; file_id: string; plain_bytes: number; metadata: string | null }>("photos_asset_encryption", { asset_id: { in: assetIds } }) : [];
  return new Map(rows.map((r) => [r.asset_id, { keyId: r.key_id, fileId: r.file_id, plainBytes: r.plain_bytes, metadata: r.metadata }]));
}

/** The stacks these photos are in. A request about some libraries sees only what of a stack is in them. */
export async function stacksOf(s: IndexScope, assetIds: string[], scope?: readonly string[]): Promise<Map<string, NonNullable<PhotoAsset["stack"]>>> {
  const mine = assetIds.length ? await s.select<{ asset_id: string; stack_id: string }>("photos_stack_asset", { asset_id: { in: assetIds } }) : [];
  if (mine.length === 0) return new Map();
  const ids = { in: [...new Set(mine.map((m) => m.stack_id))] };
  const [stacks, all] = await Promise.all([s.select<{ id: string; primary_asset_id: string }>("photos_stack", { id: ids }), s.select<{ stack_id: string; asset_id: string }>("photos_stack_asset", { stack_id: ids }, { columns: ["stack_id", "asset_id"] })]);
  if (scope) {
    const here = new Set((await s.select<{ id: string }>("photos_asset", { id: { in: all.map((a) => a.asset_id) }, library_id: { in: [...scope] } }, { columns: ["id"] })).map((a) => a.id));
    const of = (stack: string) => all.filter((a) => a.stack_id === stack && here.has(a.asset_id)).map((a) => a.asset_id).sort();
    const seen = new Map(stacks.map((k) => [k.id, { ids: of(k.id), primary: here.has(k.primary_asset_id) ? k.primary_asset_id : of(k.id)[0]! }]));
    return new Map(mine.flatMap((m) => ((seen.get(m.stack_id)?.ids.length ?? 0) > 1 ? [[m.asset_id, { id: m.stack_id, primaryAssetId: seen.get(m.stack_id)!.primary, count: seen.get(m.stack_id)!.ids.length }]] : [])));
  }
  const primary = new Map(stacks.map((k) => [k.id, k.primary_asset_id]));
  return new Map(mine.map((m) => [m.asset_id, { id: m.stack_id, primaryAssetId: primary.get(m.stack_id)!, count: all.filter((a) => a.stack_id === m.stack_id).length }]));
}

/**
 * Assets as the API shows them, in the order given. To someone who sees a photo
 * through an album or a partner, whether it is a favourite is not said: that is
 * for the people whose library it is in.
 */
export async function assetViews(s: IndexScope, rows: AssetRow[], viewer?: Viewer): Promise<PhotoAsset[]> {
  const ids = rows.map((r) => r.id);
  const [copies, media, stacks, sealed, edits] = await Promise.all([copiesOf(s, ids), mediaOf(s, ids), stacksOf(s, ids, viewer?.scope), sealedOf(s, ids), pictureEditsOf(s, ids)]);
  const theirs = (r: AssetRow) => !viewer || r.owner_id === viewer.userId || viewer.libraries.has(r.library_id);
  const pictures = await mediaOf(s, [...edits.values()].map((e) => e.picture_id));
  /** What an edit changes of how a photo is shown. */
  const edited = (r: AssetRow): Partial<PhotoAsset> => {
    const e = edits.get(r.id);
    if (!e) return {};
    const p = e.picture;
    const [mine, made] = [assetWire(r, copies.get(r.id)!, media.get(r.id)), assetWire(p, copies.get(r.id)!, pictures.get(p.id))];
    // The movement is of the original; it does not go with a picture that was changed.
    const shown = { ...(p.width && p.height ? { width: p.width, height: p.height } : {}), motion: false };
    if (!theirs(r)) return { ...shown, mime: p.mime, sizeBytes: p.size_bytes, checksum: p.checksum_sha1, thumbnail: made.thumbnail };
    return { ...shown, thumbnail: made.thumbnail === "ready" ? "ready" : mine.thumbnail, edit: { revision: e.revision, updatedAt: iso(e.updated_at), mime: p.mime, sizeBytes: p.size_bytes } };
  };
  return rows.map((r) => ({ ...assetWire(r, copies.get(r.id)!, media.get(r.id)), ...(sealed.has(r.id) ? { encrypted: sealed.get(r.id)! } : {}), ...(theirs(r) ? { stack: stacks.get(r.id) ?? null } : { favourite: false }), ...edited(r) }));
}

export type AssetPart = "thumbnail" | "preview" | "full" | "original" | "playback" | "motion";

/**
 * The file behind one of an asset's parts; a string says why there is none.
 * With `madeOnly`, never the original nor a piece of it, which say where and
 * when they were taken: only what the pipeline made, which does not.
 *
 * Of an edited photo everybody gets the picture that was made of it. The people
 * whose library it is in (`theirs`) can have the original too; for anybody else
 * there is none, nor its movement.
 */
export async function partOf(s: IndexScope, row: AssetRow, media: MediaRow | undefined, part: AssetPart, madeOnly = false, theirs = false): Promise<Served | "icon" | "not_ready" | "not_found"> {
  const edit = part === "original" && theirs ? undefined : (await pictureEditsOf(s, [row.id])).get(row.id);
  if (part === "motion" || part === "playback") return edit && !theirs ? "not_found" : partOfFile(s, row, media, part, madeOnly);
  const of = part === "full" ? "original" : part;
  if (!edit) return partOfFile(s, row, media, of, madeOnly);
  const made = await partOfFile(s, edit.picture, (await mediaOf(s, [edit.picture_id])).get(edit.picture_id), of, madeOnly);
  // Until its thumbnails are made, those who may see the original see that one's.
  if (typeof made === "string") return theirs ? partOfFile(s, row, media, of, madeOnly) : made;
  return of === "original" ? { ...made, filename: editedName(row, edit.picture) } : made;
}

/** The photo's name with the picture's own ending. */
export const editedName = (row: AssetRow, picture: AssetRow): string => `${(row.original_name ?? row.id).replace(/\.[^.]*$/, "")}${extensionOf(picture.mime)}`;

async function partOfFile(s: IndexScope, row: AssetRow, media: MediaRow | undefined, part: Exclude<AssetPart, "full">, madeOnly: boolean): Promise<Served | "icon" | "not_ready" | "not_found"> {
  const at = async (where: Record<string, string>) => (await s.select<{ connection_id: string; path: string }>("photos_replica", { ...where, state: "ok" }, { columns: ["connection_id", "path"] })).map((r) => ({ connectionId: r.connection_id, path: r.path }));
  const original = async (r: AssetRow): Promise<Served> => ({ ...(await sourcesOf(s, [r.id])).get(r.id)!, type: r.mime, size: r.size_bytes, filename: r.original_name });
  const made = async (r: AssetRow, about: MediaRow | undefined, kind: string): Promise<Served | null> => {
    if (ofOldFile(r.pipeline_state, about)) return null;
    const d = await s.first<{ id: string; mime: string; size_bytes: number }>("photos_derivative", { asset_id: r.id, kind });
    return d && { replicas: await at({ derivative_id: d.id }), type: d.mime, size: d.size_bytes };
  };
  if (part === "original") return madeOnly ? "not_found" : original(row);
  if (part === "playback") return isVideoType(row.mime) ? ((await made(row, media, "video_preview")) ?? (madeOnly ? "not_found" : original(row))) : "not_found";
  if (part === "motion") {
    if (media?.motion_asset_id) {
      const clip = await s.first<AssetRow>("photos_asset", { id: media.motion_asset_id });
      return clip ? ((await made(clip, (await mediaOf(s, [clip.id])).get(clip.id), "video_preview")) ?? (madeOnly ? "not_found" : original(clip))) : "not_found";
    }
    if (madeOnly) return "not_found";
    if (!media?.motion_length) return "not_found";
    return { ...(await sourcesOf(s, [row.id])).get(row.id)!, type: "video/mp4", size: media.motion_length, offset: media.motion_offset! };
  }
  const still = await made(row, media, part === "thumbnail" ? "thumb" : "preview");
  return still ?? (media?.still === "icon" || row.pipeline_state === "failed" ? "icon" : "not_ready");
}
