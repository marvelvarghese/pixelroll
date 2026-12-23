import type { UploadedAsset } from "@saas/contracts/photos";
import { isRawType, isVideoType, typeOf } from "@saas/media";
import { encryptedOf, bucketOf, newId, replicaChecksumKind, type IndexScope, type TenantContext } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import { ENCRYPTED_TYPE, readEncryptedUpload } from "./encryption.js";
import type { Env } from "./env.js";
import { emit } from "./events.js";
import { errorResponse } from "./http.js";
import { startPipeline } from "./jobs.js";
import { joinLivePhoto } from "./live.js";
import { ASSET_ID_RE } from "./open.js";
import { folderPath } from "./folders.js";
import { monthFolder, originalKey } from "./original-key.js";
import { PIPELINE } from "./pipeline.js";
import { askKeeper, short } from "./placement.js";
import { StorageCallError, storeOriginal } from "./storage-client.js";
import { deleteFiles, erase } from "./trash.js";
import { filenameOf, readUpload } from "./upload.js";

// Taking a file in: its copies on the user's storage, its rows, its job. Used
// by a person's upload and by a visitor's through a shared link.

export async function sha(algo: "SHA-1" | "SHA-256", b: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest(algo, new Uint8Array(b));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** The video a phone uploaded just before its still, named by the client: theirs, in this library. */
async function liveVideo(s: IndexScope, id: string, libraryId: string, ownerId: string) {
  if (!ASSET_ID_RE.test(id)) return null;
  const v = await s.first<AssetRow>("photos_asset", { id, library_id: libraryId, owner_id: ownerId, trashed_at: null });
  // One that is another photo's already stays that photo's.
  return v && isVideoType(v.mime) && !(await s.first("photos_asset_media", { motion_asset_id: id }, { columns: ["asset_id"] })) ? v : null;
}

/** Stores the request's body as an asset of `ownerId` in a library the caller has checked. */
export async function storeAsset(request: Request, env: Env, ctx: TenantContext, s: IndexScope, libraryId: string, ownerId: string, requestId: string): Promise<UploadedAsset | Response> {
  const keyId = (await encryptedOf(env, ctx, [libraryId])).get(libraryId) ?? null;
  const sealed = request.headers.get("x-pixelroll-encryption");
  if (sealed !== null && keyId === null) return errorResponse("validation_failed", "This library is not encrypted", 400, requestId);
  const declared = request.headers.get("content-type") ?? "";
  // What an encrypted photo is called, and what type it is, is in its metadata, which only its people can read.
  const name = keyId ? null : filenameOf(request.headers);
  const mime = keyId ? ENCRYPTED_TYPE : typeOf(declared, name);
  if (!mime) return errorResponse("unsupported_media_type", `Unsupported type ${declared.split(";")[0]!.slice(0, 100) || "(none)"}`, 415, requestId);
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  const encrypted = keyId ? readEncryptedUpload(sealed, bytes, keyId) : null;
  if (typeof encrypted === "string") return errorResponse("encryption_required", encrypted, 400, requestId);
  const takenHeader = Date.parse(request.headers.get("x-pixelroll-taken-at") ?? "");
  const deviceId = (request.headers.get("x-pixelroll-device-id") ?? "").slice(0, 128) || null;
  const deviceAssetId = encrypted ? null : (request.headers.get("x-pixelroll-device-asset-id") ?? "").slice(0, 256) || null;
  const folder = encrypted ? null : folderPath(request.headers.get("x-pixelroll-folder"));
  const favourite = request.headers.get("x-pixelroll-favourite") === "true" ? 1 : 0;
  const now = Date.now();
  const takenAt = Number.isFinite(takenHeader) ? takenHeader : now;
  // Encrypted twice, one photo is two files: that it is the same is known by its tag.
  const [sha1, sha256] = await Promise.all([encrypted ? encrypted.duplicateTag : sha("SHA-1", bytes), sha("SHA-256", bytes)]);

  const duplicate = async (): Promise<UploadedAsset | Response | null> => {
    const dup = await s.first<AssetRow>("photos_asset", { library_id: libraryId, checksum_sha1: sha1 });
    // Someone else's locked photo: that this file is here, and all else about it, is for them alone.
    if (dup?.visibility === "locked" && dup.owner_id !== ownerId) return errorResponse("conflict", "This file could not be added to the library", 409, requestId);
    return dup && { asset: (await assetViews(s, [dup]))[0]!, duplicate: true };
  };
  const known = await duplicate();
  if (known) return known;
  const live = request.headers.get("x-pixelroll-live-video");
  const clip = live && !isVideoType(mime) ? await liveVideo(s, live, libraryId, ownerId) : null;
  if (live && !clip) return errorResponse("validation_failed", "x-pixelroll-live-video: a video of yours in this library", 400, requestId);

  const assetId = newId("ast", now);
  const kind = encrypted ? encrypted.kind : isVideoType(mime) ? "video" : isRawType(mime) ? "raw" : "image";
  let stored;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, assetId, `${originalKey(assetId, takenAt, mime)}${encrypted ? ".pxe" : ""}`, bytes, mime, { libraryId, kind, mime, ownerId, takenAt, favourite: favourite === 1 }, requestId);
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, err.code === "no_connections" ? "Add a storage connection before uploading" : "Storage did not take the file", err.status, requestId);
    throw err;
  }
  if (stored.copies.length === 0) return errorResponse("under_replicated", "No copy could be written", 502, requestId);
  const verified = stored.copies.length;
  const state = verified >= stored.wanted ? "ok" : verified === 1 ? "last_copy" : "under";
  try {
    await s.atomically([
      s.insertStatement("photos_asset", {
        id: assetId, library_id: libraryId, owner_id: ownerId, checksum_sha1: sha1, kind, mime, size_bytes: bytes.byteLength, original_name: name,
        taken_at: takenAt, replica_state: state, pipeline_state: encrypted ? "done" : "pending", created_at: now, updated_at: now,
        device_id: deviceId, device_asset_id: deviceAssetId, favourite, width: encrypted?.width ?? null, height: encrypted?.height ?? null, duration_ms: encrypted?.durationMs ?? null,
      }),
      ...(encrypted
        ? [
            s.insertStatement("photos_asset_encryption", { asset_id: assetId, library_id: libraryId, key_id: encrypted.keyId, file_id: encrypted.fileId, plain_bytes: encrypted.plainBytes, metadata: encrypted.metadata ?? null }),
            s.insertStatement("photos_asset_media", { asset_id: assetId, library_id: libraryId, still: "icon", reason: "encrypted", processed_at: now }),
          ]
        : [s.insertStatement("photos_job", { asset_id: assetId, kind: PIPELINE, library_id: libraryId, state: "pending", updated_at: now })]),
      ...stored.copies.map((c) =>
        s.insertStatement("photos_replica", {
          id: newId("rep", now), asset_id: assetId, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum,
          checksum_kind: replicaChecksumKind(c.checksumKind), sha256, size_bytes: c.sizeBytes, state: "ok", verified_at: now, created_at: now,
        }),
      ),
      s.insertStatement("photos_asset_folder", { asset_id: assetId, library_id: libraryId, folder: folder ?? monthFolder(takenAt) }),
      s.bucketDelta(libraryId, bucketOf(takenAt), 1),
      ...short(s, { id: assetId, library_id: libraryId }, stored, now),
      change(s, "asset", assetId, "upsert", now, libraryId),
    ]);
  } catch (err) {
    // The same file twice at once: the other request got there first.
    const other = await duplicate();
    if (other) return other;
    throw err;
  }
  if (!encrypted && (await encryptedOf(env, ctx, [libraryId])).has(libraryId)) {
    // The library became encrypted while this was on its way (encryption.ts): it is not kept.
    await erase(env, ctx, s, [assetId], requestId, undefined, undefined, { unwanted: true });
    await deleteFiles(env, ctx, s, 20, requestId);
    return errorResponse("encryption_required", "This library takes only files that were encrypted with its key", 409, requestId);
  }
  if (encrypted && (await encryptedOf(env, ctx, [libraryId])).get(libraryId) !== keyId) {
    // The other way round: it did not become encrypted after all, and nobody could look up the key to this photo.
    await erase(env, ctx, s, [assetId], requestId, undefined, undefined, { unwanted: true });
    await deleteFiles(env, ctx, s, 20, requestId);
    return errorResponse("conflict", "This library is not encrypted: a photo was added to it before it could be. Look at it again", 409, requestId);
  }
  if (clip) await joinLivePhoto(s, { id: assetId, library_id: libraryId, owner_id: ownerId, kind, mime, taken_at: takenAt }, clip, now);
  if (!encrypted) await startPipeline(env, ctx.tenantId, assetId);
  if (verified < stored.wanted || stored.lock || stored.shards) await askKeeper(env, ctx, requestId);
  await emit(env, ctx, "photos.asset.created", { kind: "photos_asset", id: assetId }, { assetId, libraryId, kind }, requestId);
  const [asset] = await assetViews(s, [(await s.first<AssetRow>("photos_asset", { id: assetId }))!]);
  return { asset: asset!, duplicate: false, failed: stored.failed };
}
