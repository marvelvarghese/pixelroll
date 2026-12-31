import type { EncryptedUpload, UploadedAsset } from "@saas/contracts/photos";
import { isRawType, isVideoType, typeOf } from "@saas/media";
import { bucketOf, encryptedOf, newId, replicaChecksumKind, type IndexScope, type TenantContext } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import type { Edits } from "./edits.js";
import { ENCRYPTED_TYPE, readEncryptedUpload } from "./encryption.js";
import type { Env } from "./env.js";
import { emit } from "./events.js";
import { errorResponse } from "./http.js";
import { startPipeline } from "./jobs.js";
import { joining } from "./live.js";
import { ASSET_ID_RE } from "./open.js";
import { folderPath } from "./folders.js";
import { monthFolder, originalKey } from "./original-key.js";
import { photosOfPictures } from "./picture-edits.js";
import { PIPELINE } from "./pipeline.js";
import { askKeeper, short } from "./placement.js";
import { StorageCallError, storeOriginal, type StoreResult } from "./storage-client.js";
import { deleteFiles, erase, fileDeletes } from "./trash.js";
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

export const kindOf = (mime: string): "video" | "raw" | "image" => (isVideoType(mime) ? "video" : isRawType(mime) ? "raw" : "image");

/** What is known about a file before anything has read it. */
export interface About {
  mime: string;
  name: string | null;
  takenAt: number;
  folder: string | null;
  favourite: boolean;
  deviceId: string | null;
  deviceAssetId: string | null;
  /** Where it goes from the start; the timeline when nothing is said. */
  visibility?: "archive" | "locked" | "hidden";
  /** What is known better than the file knows it (PXM-3): kept as a person's changes are. */
  edits?: Edits;
}

/** What the request says about its file, or why it cannot be taken. */
export function aboutOf(headers: Headers, requestId: string, now = Date.now(), encrypted = false): About | Response {
  const declared = headers.get("content-type") ?? "";
  // What an encrypted photo is called, and what type it is, is in its metadata, which only its people can read.
  const name = encrypted ? null : filenameOf(headers);
  const mime = encrypted ? ENCRYPTED_TYPE : typeOf(declared, name);
  if (!mime) return errorResponse("unsupported_media_type", `Unsupported type ${declared.split(";")[0]!.slice(0, 100) || "(none)"}`, 415, requestId);
  const taken = Date.parse(headers.get("x-pixelroll-taken-at") ?? "");
  const visibility = headers.get("x-pixelroll-visibility");
  return {
    mime,
    name,
    takenAt: Number.isFinite(taken) ? taken : now,
    folder: encrypted ? null : folderPath(headers.get("x-pixelroll-folder")),
    favourite: headers.get("x-pixelroll-favourite") === "true",
    deviceId: (headers.get("x-pixelroll-device-id") ?? "").slice(0, 128) || null,
    deviceAssetId: encrypted ? null : (headers.get("x-pixelroll-device-asset-id") ?? "").slice(0, 256) || null,
    ...(visibility === "archive" || visibility === "locked" ? { visibility } : {}),
  };
}

/**
 * The photo in this library that is this same file, if it has one. `hidden`: it is
 * someone else's locked photo. That this file is here, and all else about it, is
 * for them alone.
 */
export async function sameFile(s: IndexScope, libraryId: string, sha1: string, personId: string): Promise<UploadedAsset | "hidden" | null> {
  const dup = await s.first<AssetRow>("photos_asset", { library_id: libraryId, checksum_sha1: sha1 });
  if (dup && isHidden(dup, personId)) return "hidden";
  // The picture of an edited photo: that photo is here.
  const photo = dup && (await photosOfPictures(s, [dup.id])).get(dup.id);
  const [of] = photo ? await s.select<AssetRow>("photos_asset", { id: photo }) : [];
  if (of) return { asset: (await assetViews(s, [of]))[0]!, duplicate: true };
  return dup && { asset: (await assetViews(s, [dup]))[0]!, duplicate: true };
}

export const isHidden = (a: Pick<AssetRow, "visibility" | "owner_id">, personId: string): boolean => a.visibility === "locked" && a.owner_id !== personId;
export const HIDDEN = { code: "conflict", message: "This file could not be added to the library" };
export const SEALED = { code: "encryption_required", message: "This library takes only files that were encrypted with its key" };
export const hiddenFile = (requestId: string): Response => errorResponse(HIDDEN.code, HIDDEN.message, 409, requestId);

/** The video named for a still by `x-pixelroll-live-video`; null when none is; or a refusal. */
export async function clipFor(s: IndexScope, live: string | null, mime: string, libraryId: string, ownerId: string, requestId: string): Promise<AssetRow | null | Response> {
  if (!live) return null;
  return (!isVideoType(mime) && (await liveVideo(s, live, libraryId, ownerId))) || errorResponse("validation_failed", "x-pixelroll-live-video: a video of yours in this library", 400, requestId);
}

export interface NewAsset {
  id: string;
  libraryId: string;
  ownerId: string;
  about: About;
  sha1: string;
  /** Of the bytes, where they were read; not every way of proving a file gives it. */
  sha256: string | null;
  sizeBytes: number;
  copies: StoreResult["copies"];
  wanted: number;
  /** Why there are fewer copies than wanted, where storage said. */
  reasons?: StoreResult["reasons"];
  /** Its policy wants one copy locked, or shards: the keeper's work. */
  lock?: true;
  shards?: true;
  /** What came with a file that was encrypted in its owner's app. */
  encrypted?: EncryptedUpload | null;
  clip: AssetRow | null;
  /** After this moment the file may have been taken away, so no photo is written. */
  until?: number;
  /** Written with the photo or not at all. */
  also?: D1PreparedStatement[];
  /** One of many: whoever adds them wakes the keeper when they are in. */
  quiet?: boolean;
}

/**
 * Writes the rows of a photo whose copies are on storage and proven, and
 * starts its pipeline. When the same file got there first, answers that one;
 * the copies are then the caller's to take away, as they are when the library
 * became encrypted meanwhile and this file is not (`sealed`).
 */
export async function recordAsset(env: Env, ctx: TenantContext, s: IndexScope, a: NewAsset, requestId: string): Promise<UploadedAsset | "hidden" | "sealed" | "unsealed"> {
  const { about, libraryId, ownerId } = a;
  const encrypted = a.encrypted ?? null;
  const now = Date.now();
  const verified = a.copies.length;
  const state = verified >= a.wanted ? "ok" : verified === 1 ? "last_copy" : "under";
  const kind = encrypted?.kind ?? kindOf(about.mime);
  if (a.until !== undefined && Date.now() > a.until) throw new Error("too late to record this file");
  try {
    await s.atomically([
      s.insertStatement("photos_asset", {
        id: a.id, library_id: libraryId, owner_id: ownerId, checksum_sha1: a.sha1, kind, mime: about.mime, size_bytes: a.sizeBytes, original_name: about.name,
        taken_at: about.takenAt, replica_state: state, pipeline_state: encrypted ? "done" : "pending", created_at: now, updated_at: now,
        device_id: about.deviceId, device_asset_id: about.deviceAssetId, favourite: about.favourite ? 1 : 0,
        ...(encrypted ? { width: encrypted.width ?? null, height: encrypted.height ?? null, duration_ms: encrypted.durationMs ?? null } : {}),
        ...(about.visibility ? { visibility: about.visibility, archived: about.visibility === "archive" ? 1 : 0 } : {}),
      }),
      ...(encrypted
        ? [
            s.insertStatement("photos_asset_encryption", { asset_id: a.id, library_id: libraryId, key_id: encrypted.keyId, file_id: encrypted.fileId, plain_bytes: encrypted.plainBytes, metadata: encrypted.metadata ?? null }),
            s.insertStatement("photos_asset_media", { asset_id: a.id, library_id: libraryId, still: "icon", reason: "encrypted", processed_at: now }),
          ]
        : [s.insertStatement("photos_job", { asset_id: a.id, kind: PIPELINE, library_id: libraryId, state: "pending", updated_at: now })]),
      ...a.copies.map((c) =>
        s.insertStatement("photos_replica", {
          id: newId("rep", now), asset_id: a.id, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum,
          checksum_kind: replicaChecksumKind(c.checksumKind), sha256: a.sha256, size_bytes: c.sizeBytes, state: "ok", verified_at: now, created_at: now,
        }),
      ),
      s.insertStatement("photos_asset_folder", { asset_id: a.id, library_id: libraryId, folder: about.folder ?? monthFolder(about.takenAt) }),
      ...short(s, { id: a.id, library_id: libraryId }, { copies: a.copies, wanted: a.wanted, failed: [], ...(a.reasons ? { reasons: a.reasons } : {}), ...(a.lock ? { lock: a.lock } : {}), ...(a.shards ? { shards: a.shards } : {}) }, now),
      // A month counts what its timeline shows.
      s.bucketDelta(libraryId, bucketOf(about.takenAt), about.visibility ? 0 : 1),
      ...(about.edits && Object.keys(about.edits).length ? [s.insertStatement("photos_asset_edit", { asset_id: a.id, edits: JSON.stringify(about.edits), updated_by: ownerId, updated_at: now })] : []),
      ...(a.clip ? joining(s, { id: a.id, library_id: libraryId, kind }, a.clip, about.visibility === "locked", now) : []),
      ...(a.also ?? []),
      change(s, "asset", a.id, "upsert", now, libraryId),
    ]);
  } catch (err) {
    // The same file twice at once: the other request got there first.
    const other = await sameFile(s, libraryId, a.sha1, ownerId);
    if (other) return other;
    throw err;
  }
  if (((await encryptedOf(env, ctx, [libraryId])).get(libraryId) ?? null) !== (encrypted?.keyId ?? null)) {
    // The library became encrypted while this was on its way (encryption.ts): it is not kept. Or the
    // other way round: it did not after all, and nobody could look up the key to this photo.
    // Its video is a photo of its own again: it goes the way of whatever else was here before.
    if (a.clip) await s.atomically([s.updateStatement("photos_asset_media", { asset_id: a.id }, { motion_asset_id: null }), s.updateStatement("photos_asset", { id: a.clip.id }, { visibility: a.clip.visibility }), s.bucketRecount(libraryId, bucketOf(a.clip.taken_at))]);
    await erase(env, ctx, s, [a.id], requestId, undefined, undefined, { unwanted: true, files: "caller" });
    return encrypted ? "unsealed" : "sealed";
  }
  if (!encrypted) await startPipeline(env, ctx.tenantId, a.id);
  if ((verified < a.wanted || a.lock || a.shards) && !a.quiet) await askKeeper(env, ctx, requestId);
  await emit(env, ctx, "photos.asset.created", { kind: "photos_asset", id: a.id }, { assetId: a.id, libraryId, kind }, requestId);
  const [asset] = await assetViews(s, [(await s.first<AssetRow>("photos_asset", { id: a.id }))!]);
  return { asset: asset!, duplicate: false };
}

/** Stores the request's body as an asset of `ownerId` in a library the caller has checked. */
export async function storeAsset(request: Request, env: Env, ctx: TenantContext, s: IndexScope, libraryId: string, ownerId: string, requestId: string): Promise<UploadedAsset | Response> {
  const keyId = (await encryptedOf(env, ctx, [libraryId])).get(libraryId) ?? null;
  const sealed = request.headers.get("x-pixelroll-encryption");
  if (sealed !== null && keyId === null) return errorResponse("validation_failed", "This library is not encrypted", 400, requestId);
  const about = aboutOf(request.headers, requestId, Date.now(), keyId !== null);
  if (about instanceof Response) return about;
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  const encrypted = keyId ? readEncryptedUpload(sealed, bytes, keyId) : null;
  if (typeof encrypted === "string") return errorResponse("encryption_required", encrypted, 400, requestId);
  // Encrypted twice, one photo is two files: that it is the same is known by its tag.
  const [sha1, sha256] = await Promise.all([encrypted ? encrypted.duplicateTag : sha("SHA-1", bytes), sha("SHA-256", bytes)]);
  const known = await sameFile(s, libraryId, sha1, ownerId);
  if (known === "hidden") return hiddenFile(requestId);
  if (known) return known;
  const clip = await clipFor(s, request.headers.get("x-pixelroll-live-video"), about.mime, libraryId, ownerId, requestId);
  if (clip instanceof Response) return clip;

  const id = newId("ast");
  const facts = { libraryId, kind: encrypted?.kind ?? kindOf(about.mime), mime: about.mime, ownerId, takenAt: about.takenAt, favourite: about.favourite };
  let stored;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, id, `${originalKey(id, about.takenAt, about.mime)}${encrypted ? ".pxe" : ""}`, bytes, about.mime, facts, requestId);
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, err.code === "no_connections" ? "Add a storage connection before uploading" : "Storage did not take the file", err.status, requestId);
    throw err;
  }
  if (stored.copies.length === 0) return errorResponse("under_replicated", "No copy could be written", 502, requestId);
  const { lock, shards } = stored;
  const done = await recordAsset(env, ctx, s, { id, libraryId, ownerId, about, sha1, sha256, sizeBytes: bytes.byteLength, copies: stored.copies, wanted: stored.wanted, reasons: stored.reasons, ...(lock ? { lock } : {}), ...(shards ? { shards } : {}), clip, encrypted }, requestId);
  if (typeof done !== "string" && !done.duplicate) return { ...done, failed: stored.failed };
  // The same file came twice at once, and the other one is kept; or the library became encrypted, and this one was not.
  await s.atomically(fileDeletes(s, stored.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: c.sizeBytes })), Date.now()));
  if (done === "sealed" || done === "unsealed") {
    await deleteFiles(env, ctx, s, 20, requestId);
    if (done === "sealed") return errorResponse(SEALED.code, SEALED.message, 409, requestId);
    return errorResponse("conflict", "This library is not encrypted: a photo was added to it before it could be. Look at it again", 409, requestId);
  }
  return done === "hidden" ? hiddenFile(requestId) : done;
}
