import type { UploadedAsset } from "@saas/contracts/photos";
import { isRawType, isVideoType, typeOf } from "@saas/media";
import { aiPeople, aiResults, editableAssets, filesLeft, heldBack, newId, replicaChecksumKind } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import { editsOf, placing, withEdits } from "./edits.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { startPipeline } from "./jobs.js";
import { mediaOf } from "./media.js";
import { open } from "./open.js";
import { originalKey } from "./original-key.js";
import { pictureIdsOf } from "./picture-edits.js";
import { PIPELINE } from "./pipeline.js";
import { albumsThatCount, askKeeper, short } from "./placement.js";
import { sha } from "./store-asset.js";
import { StorageCallError, storeOriginal, type StoreResult } from "./storage-client.js";
import { badFilesNow, deleteFiles, erase, fileDeletes, filesNow, mayErase, sayingLocked, type Wait } from "./trash.js";
import { filenameOf, readUpload } from "./upload.js";

// A new file for a photo (PXA-12): one edited elsewhere takes the place of its
// original and stays in its albums, with its tags and what was said about it.
//
//   PUT …/photos/assets/{ast}/original?deleteFilesNow=   the body is the file
//
// The new copies are written beside the old ones, then the rows change in one
// batch, then the old files go. At no moment is there no original.
//
// What was known only from the old file goes in the same batch: its pictures
// are shown to nobody from then on, and its place, camera and what models read
// in it are dropped. It may have been replaced for just that. What a person
// said about the photo stays.

export const REPLACE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26})\/original$/;

export async function handleReplace(request: Request, env: Env, wait: Wait, org: string, assetId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const { s, ctx } = o;
  const [row] = await editableAssets<AssetRow>(env, ctx, o.viewer, [assetId]);
  if (!row || row.trashed_at !== null) return errorResponse("asset_not_found", "No such asset", 404, requestId);
  if (!mayErase(o, row)) return errorResponse("library_forbidden", "Only whoever added a photo, or its library's owner, can replace its file", 403, requestId);
  // What is being made of the old file would be written over the new one's.
  if (row.pipeline_state === "running") return errorResponse("conflict", "This photo is still being processed; try again in a minute", 409, requestId);
  // Its thumbnails and its sealed metadata would be of the old file: add the new one as a photo of its own.
  if (await s.first("photos_asset_encryption", { asset_id: assetId }, { columns: ["asset_id"] })) return errorResponse("encrypted", "An encrypted photo's file cannot be replaced; add the new one and delete this", 409, requestId);
  // The old file waits some days in the trash of its storage, unless it was to be got rid of.
  const asked = new URL(request.url).searchParams.get("deleteFilesNow");
  const due = filesNow(asked === null ? undefined : asked === "true" ? true : asked === "false" ? false : asked);
  if (due === null) return badFilesNow(requestId);
  const name = filenameOf(request.headers) ?? row.original_name;
  const mime = typeOf(request.headers.get("content-type") ?? "", name);
  if (!mime || isVideoType(mime) !== isVideoType(row.mime)) return errorResponse("unsupported_media_type", "A photo is replaced by a photo, and a video by a video", 415, requestId);
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  const [sha1, sha256] = await Promise.all([sha("SHA-1", bytes), sha("SHA-256", bytes)]);
  const same = await s.first<AssetRow>("photos_asset", { library_id: row.library_id, checksum_sha1: sha1 });
  if (same?.id === assetId) return successResponse({ asset: (await assetViews(s, [row], o.viewer))[0]!, duplicate: true } satisfies UploadedAsset, requestId);
  // An edit was made of the old file, and so was its picture: they go with it.
  const [picture] = await pictureIdsOf(s, [assetId]);
  const taken = () => errorResponse("conflict", "This file could not be added to the library: it may be there already", 409, requestId);
  if (same) return taken();

  const now = Date.now();
  // A name of its own: the old file stays whole until the new one counts.
  const key = originalKey(assetId, row.taken_at, mime).replace(assetId, `${assetId}-${now.toString(36)}${crypto.randomUUID().slice(0, 8)}`);
  // For the rules that say where it goes; whether it is still a live photo is looked at again below.
  const rough = isVideoType(mime) ? "video" : isRawType(mime) ? "raw" : row.kind === "live" ? "live" : "image";
  const albumIds = await albumsThatCount(env, ctx, s, assetId);
  const left = await filesLeft(s, [assetId]);
  let stored: StoreResult;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, assetId, key, bytes, mime, { libraryId: row.library_id, kind: rough, mime, ownerId: row.owner_id, takenAt: row.taken_at, favourite: row.favourite === 1, albumIds }, requestId);
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, "Storage did not take the file", err.status, requestId);
    throw err;
  }
  if (stored.copies.length === 0) return errorResponse("under_replicated", "No copy could be written", 502, requestId);
  const [edits, media] = await Promise.all([editsOf(s, [assetId]).then((e) => e.get(assetId) ?? {}), mediaOf(s, [assetId]).then((m) => m.get(assetId))]);
  const verified = stored.copies.length;
  const written = stored.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: bytes.byteLength }));
  let locked: Awaited<ReturnType<typeof sayingLocked>>;
  try {
    const statements = [
      // Still the photo that was read: not given another file, trashed or taken up by the pipeline meanwhile.
      s.onlyIfStatement("photos_asset", { id: assetId, checksum_sha1: row.checksum_sha1, trashed_at: null, pipeline_state: { not: "running" } }),
      // Before the photo's name changes, too: the trash knows the file by its own.
      s.trashOriginals([assetId], now, { due }),
      s.deleteStatement("photos_replica", { asset_id: assetId }),
      s.deleteStatement("photos_shard", { asset_id: assetId }),
      s.deleteStatement("photos_erasure", { asset_id: assetId }),
      // Another file, locked as a new one is.
      s.deleteStatement("photos_asset_lock", { asset_id: assetId }),
      s.deleteStatement("photos_picture_edit", { asset_id: assetId }),
      ...(picture ? [s.updateStatement("photos_asset", { id: picture }, { trashed_at: now, updated_at: now })] : []),
      s.updateStatement("photos_asset", { id: assetId }, {
        checksum_sha1: sha1, mime, kind: isVideoType(mime) ? "video" : isRawType(mime) ? "raw" : media?.motion_asset_id ? "live" : "image", size_bytes: bytes.byteLength, original_name: name,
        width: null, height: null, duration_ms: null, replica_state: verified >= stored.wanted ? "ok" : verified === 1 ? "last_copy" : "under", pipeline_state: "pending", updated_at: now,
        exif: JSON.stringify(withEdits({}, edits)), tz: edits.tz ?? null, geo_lat: edits.place?.lat ?? null, geo_lon: edits.place?.lon ?? null,
      }),
      s.upsertStatement("photos_asset_media", ["asset_id"], { asset_id: assetId, library_id: row.library_id, still: null, playback: null, reason: null, content_id: null, motion_offset: null, motion_length: null }),
      await placing(s, assetId, row.library_id, edits.place),
      // What models said about the old picture, and who was in it, is not true of the new one.
      ...aiResults(env, ctx).forgetStatements([assetId]),
      ...aiPeople(env, ctx).forgetStatements([{ id: assetId, library_id: row.library_id }], now),
      ...stored.copies.map((c) =>
        s.insertStatement("photos_replica", {
          id: newId("rep", now), asset_id: assetId, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum, checksum_kind: replicaChecksumKind(c.checksumKind),
          sha256, size_bytes: c.sizeBytes, state: "ok", verified_at: now, created_at: now,
        }),
      ),
      s.upsertStatement("photos_job", ["asset_id", "kind"], { asset_id: assetId, kind: PIPELINE, library_id: row.library_id, state: "pending", attempts: 0, reason: null, updated_at: now }),
      // What was asked for the old file is off; what the new one lacks is asked for.
      s.deleteStatement("photos_repair", { asset_id: assetId }),
      ...short(s, row, stored, now),
      change(s, "asset", assetId, "upsert", now, row.library_id),
    ];
    locked = await sayingLocked(s, [row], () => s.atomically(statements));
  } catch (err) {
    // Not kept, so its files are not either. Where the batch did go through and
    // only its answer was lost, `deleteFiles` sees that the photo names them.
    await s.atomically(fileDeletes(s, written, now));
    wait(deleteFiles(env, ctx, s, 10, requestId));
    if (heldBack(err)) return errorResponse("conflict", "This photo was changed at the same moment; look at it again before replacing its file", 409, requestId);
    if (/UNIQUE/i.test(String(err))) return taken();
    throw err;
  }
  await startPipeline(env, ctx.tenantId, assetId, now);
  if (picture) await erase(env, ctx, s, [picture], requestId, undefined, undefined, { unwanted: true });
  // For what it lacks, and for the old file on its way to the trash.
  wait(askKeeper(env, ctx, requestId));
  const [asset] = await assetViews(s, (await s.select<AssetRow>("photos_asset", { id: assetId })), o.viewer);
  return successResponse({ asset: asset!, duplicate: false, failed: stored.failed, ...(locked.filesLocked ? { filesLocked: locked.filesLocked } : {}), ...(left ? { filesLeft: left } : {}) } satisfies UploadedAsset, requestId);
}
