import type { SavedPhotoEdit } from "@saas/contracts/photos";
import { isNoPhotoEdit, PHOTO_EDIT_MAX_BYTES, readPhotoEdit, writePhotoEdit } from "@saas/contracts/photo-edits";
import { isRawType, isVideoType, typeOf } from "@saas/media";
import { bucketOf, editableAssets, heldBack, newId, readableAssets, type IndexScope } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { iso, open } from "./open.js";
import { originalKey } from "./original-key.js";
import { recordAsset, sha } from "./store-asset.js";
import { StorageCallError, storeOriginal, type StoreResult } from "./storage-client.js";
import { deleteFiles, erase, fileDeletes, type Wait } from "./trash.js";
import { filenameOf, readUpload } from "./upload.js";

// An edited photo is one photo (PXE-2). Its original stays where it is, with
// its copies; beside it are the settings of the edit and the picture that an
// app made with them.
//
//   GET    …/photos/assets/{ast}/edit              the settings, or null
//   PUT    …/photos/assets/{ast}/edit              the body is the picture; `x-pixelroll-edit` the settings
//   DELETE …/photos/assets/{ast}/edit?revision=    back to the original
//
// The picture is an asset of its own, hidden behind the photo as the moving
// half of a live photo is, so it is stored, checked, moved and deleted as
// every file is. Whoever looks at the photo sees it (`partOf`). Someone who is
// not of its library never gets the original of an edited photo: what was cut
// off was cut off for a reason.
//
// Whoever saves an edit says which one they had seen (`revision`, 0 for none).
// If there is another by now it is refused, and nothing is lost.

export const PICTURE_EDIT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets\/(ast_[0-9A-HJKMNP-TV-Z]{26})\/edit$/;

export interface PictureEditRow {
  asset_id: string;
  picture_id: string;
  settings: string;
  revision: number;
  updated_by: string;
  updated_at: number;
}
const COLUMNS = { columns: ["asset_id", "picture_id", "settings", "revision", "updated_by", "updated_at"] };

/** Of these photos, those that were edited, with the picture made of each. */
export async function pictureEditsOf(s: IndexScope, assetIds: string[]): Promise<Map<string, PictureEditRow & { picture: AssetRow }>> {
  const rows = assetIds.length ? await s.select<PictureEditRow>("photos_picture_edit", { asset_id: { in: assetIds } }, COLUMNS) : [];
  if (rows.length === 0) return new Map();
  const pictures = new Map((await s.select<AssetRow>("photos_asset", { id: { in: rows.map((r) => r.picture_id) } })).map((p) => [p.id, p]));
  return new Map(rows.flatMap((r) => (pictures.has(r.picture_id) ? [[r.asset_id, { ...r, picture: pictures.get(r.picture_id)! }] as const] : [])));
}

/** The pictures behind these photos: they go where their photos go. */
export async function pictureIdsOf(s: IndexScope, assetIds: string[]): Promise<string[]> {
  return assetIds.length ? (await s.select<{ picture_id: string }>("photos_picture_edit", { asset_id: { in: assetIds } }, { columns: ["picture_id"] })).map((r) => r.picture_id) : [];
}

/** Of these assets, those that are the picture of an edited photo, and which photo's. */
export async function photosOfPictures(s: IndexScope, assetIds: string[]): Promise<Map<string, string>> {
  const rows = assetIds.length ? await s.select<{ asset_id: string; picture_id: string }>("photos_picture_edit", { picture_id: { in: assetIds } }, { columns: ["asset_id", "picture_id"] }) : [];
  return new Map(rows.map((r) => [r.picture_id, r.asset_id]));
}

/** The settings in a request's header: base64url of JSON, since a header holds only Latin-1. */
function settingsOf(header: string | null): unknown {
  if (!header || header.length > PHOTO_EDIT_MAX_BYTES * 1.4) return null;
  try {
    const bytes = Uint8Array.from(atob(header.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)) as unknown;
  } catch {
    return null;
  }
}
const revisionOf = (v: string | null): number | null => (v === null ? 0 : /^\d{1,9}$/.test(v) ? Number(v) : null);

const wire = (e: PictureEditRow & { picture: AssetRow }): SavedPhotoEdit => ({
  edit: JSON.parse(e.settings) as SavedPhotoEdit["edit"], revision: e.revision, updatedAt: iso(e.updated_at), updatedBy: e.updated_by,
  picture: { mime: e.picture.mime, sizeBytes: e.picture.size_bytes, width: e.picture.width, height: e.picture.height, checksum: e.picture.checksum_sha1 },
});

export async function handlePictureEdit(request: Request, env: Env, wait: Wait, org: string, assetId: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const { s, ctx, viewer } = o;
  const fail = (code: string, message: string, status: number) => errorResponse(code, message, status, requestId);
  if (request.method === "GET") {
    const [row] = await readableAssets<AssetRow>(env, ctx, viewer, [assetId]);
    if (!row) return fail("asset_not_found", "No such asset", 404);
    // What was cut off, and that anything was, is for the people whose library it is in.
    const theirs = row.owner_id === viewer.userId || viewer.libraries.has(row.library_id);
    const e = theirs ? (await pictureEditsOf(s, [assetId])).get(assetId) : undefined;
    return successResponse(e ? wire(e) : null, requestId);
  }

  const [row] = await editableAssets<AssetRow>(env, ctx, viewer, [assetId]);
  if (!row || row.trashed_at !== null || row.visibility === "hidden") return fail("asset_not_found", "No such asset", 404);
  const before = (await pictureEditsOf(s, [assetId])).get(assetId);
  const another = () => fail("conflict", "This photo was edited somewhere else meanwhile. Look at that edit first", 409);
  const answer = async (status = 200) => successResponse({ asset: (await assetViews(s, (await editableAssets<AssetRow>(env, ctx, viewer, [assetId])), viewer))[0]!, edit: ((e) => (e ? wire(e) : null))((await pictureEditsOf(s, [assetId])).get(assetId)) }, requestId, status);
  const now = Date.now();
  const touched = [s.updateStatement("photos_asset", { id: assetId }, { updated_at: now }), change(s, "asset", assetId, "upsert", now, row.library_id)];
  /** In the batch that lets go of it, so that the trash finds it if what follows is cut off. */
  const letGo = (pictureId: string) => s.updateStatement("photos_asset", { id: pictureId }, { trashed_at: now, updated_at: now });
  /** The picture of an edit that is no more. It was made from the original, and can be made again. */
  const forget = async (pictureId: string) => void (await erase(env, ctx, s, [pictureId], requestId, undefined, undefined, { unwanted: true }), wait(deleteFiles(env, ctx, s, 10, requestId)));

  if (request.method === "DELETE") {
    const seen = revisionOf(new URL(request.url).searchParams.get("revision"));
    if (seen === null) return fail("validation_failed", "revision: that of the edit to take back", 400);
    if (!before) return answer();
    if (seen !== before.revision) return another();
    try {
      await s.atomically([s.onlyIfStatement("photos_picture_edit", { asset_id: assetId, revision: seen }), s.deleteStatement("photos_picture_edit", { asset_id: assetId }), letGo(before.picture_id), ...touched]);
    } catch (err) {
      if (heldBack(err)) return another();
      throw err;
    }
    await forget(before.picture_id);
    return answer();
  }

  if (isVideoType(row.mime)) return fail("unsupported_media_type", "Only photos can be edited", 415);
  if (await s.first("photos_asset_encryption", { asset_id: assetId }, { columns: ["asset_id"] })) return fail("encrypted", "An edit of an encrypted photo cannot be kept here: PixelRoll cannot read the photo, and the picture would lie beside it unencrypted", 409);
  const seen = revisionOf(request.headers.get("x-pixelroll-edit-revision"));
  if (seen === null) return fail("validation_failed", "x-pixelroll-edit-revision: that of the edit this one goes on from, 0 for none", 400);
  const edit = readPhotoEdit(settingsOf(request.headers.get("x-pixelroll-edit")), { width: row.width ?? 1, height: row.height ?? 1 });
  if (!edit) return fail("validation_failed", "x-pixelroll-edit: the edit, as base64url of its JSON", 400);
  if (isNoPhotoEdit(edit)) return fail("validation_failed", "This edit changes nothing; delete it to go back to the original", 400);
  const settings = JSON.stringify(writePhotoEdit(edit));
  const mime = typeOf(request.headers.get("content-type") ?? "", null);
  if (!mime || isVideoType(mime) || isRawType(mime)) return fail("unsupported_media_type", "The edited picture has to be a JPEG, HEIC, WebP, AVIF or PNG", 415);
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  const [sha1, sha256] = await Promise.all([sha("SHA-1", bytes), sha("SHA-256", bytes)]);
  // Its answer was lost, and it is sent once more.
  if (before?.settings === settings && before.picture.checksum_sha1 === sha1) return answer();
  if (seen !== (before?.revision ?? 0)) return another();
  const revision = seen + 1;
  const about = { settings, revision, updated_by: actorId, updated_at: now };
  /** Still the edit that was seen, and still the photo. */
  const held = (pictureId: string) => [
    s.onlyIfStatement("photos_asset", { id: assetId, checksum_sha1: row.checksum_sha1, trashed_at: null }),
    ...(before
      ? [s.onlyIfStatement("photos_picture_edit", { asset_id: assetId, revision: seen }), s.updateStatement("photos_picture_edit", { asset_id: assetId }, { ...about, picture_id: pictureId }), ...(pictureId === before.picture_id ? [] : [letGo(before.picture_id)])]
      : [s.insertStatement("photos_picture_edit", { asset_id: assetId, library_id: row.library_id, picture_id: pictureId, ...about })]),
    ...touched,
  ];
  if (before && before.picture.checksum_sha1 === sha1) {
    try {
      await s.atomically(held(before.picture_id));
    } catch (err) {
      if (heldBack(err)) return another();
      throw err;
    }
    return answer();
  }
  const taken = () => fail("conflict", "This picture is in the library already, as a photo of its own", 409);
  if (await s.first("photos_asset", { library_id: row.library_id, checksum_sha1: sha1 }, { columns: ["id"] })) return taken();

  const id = newId("ast", now);
  let stored: StoreResult;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, id, originalKey(id, row.taken_at, mime), bytes, mime, { libraryId: row.library_id, kind: "image", mime, ownerId: row.owner_id, takenAt: row.taken_at, favourite: false }, requestId);
  } catch (err) {
    if (err instanceof StorageCallError) return fail(err.code, "Storage did not take the picture", err.status);
    throw err;
  }
  if (stored.copies.length === 0) return fail("under_replicated", "No copy could be written", 502);
  const away = async () => {
    await s.atomically(fileDeletes(s, stored.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: c.sizeBytes })), now));
    wait(deleteFiles(env, ctx, s, 10, requestId));
  };
  const name = filenameOf(request.headers) ?? row.original_name;
  try {
    const done = await recordAsset(env, ctx, s, {
      id, libraryId: row.library_id, ownerId: row.owner_id, sha1, sha256, sizeBytes: bytes.byteLength, copies: stored.copies, wanted: stored.wanted, reasons: stored.reasons, clip: null, also: held(id),
      about: { mime, name, takenAt: row.taken_at, folder: null, favourite: false, deviceId: null, deviceAssetId: null, visibility: row.visibility === "locked" ? "locked" : "hidden" },
    }, requestId);
    if (typeof done === "string" || done.duplicate) {
      await away();
      return done === "sealed" ? fail("encrypted", "This library was encrypted meanwhile", 409) : taken();
    }
  } catch (err) {
    await away();
    // Two at once, or the photo is another by now.
    if (heldBack(err) || /UNIQUE/i.test(String(err))) return another();
    throw err;
  }
  if (before) await forget(before.picture_id);
  // The photo that nobody edited counts in its month; the picture behind it never did.
  await s.atomically([s.bucketRecount(row.library_id, bucketOf(row.taken_at))]);
  return answer(before ? 200 : 201);
}
