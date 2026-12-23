import type { UploadedAsset } from "@saas/contracts/photos";
import { isRawType, isVideoType, typeOf } from "@saas/media";
import { aiPeople, aiResults, editableAssets, newId, replicaChecksumKind } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import { change } from "./changes.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { startPipeline } from "./jobs.js";
import { open } from "./open.js";
import { originalKey } from "./original-key.js";
import { PIPELINE } from "./pipeline.js";
import { sha } from "./store-asset.js";
import { StorageCallError, storeOriginal, type StoreResult } from "./storage-client.js";
import { deleteFiles, fileDeletes, mayErase, type Wait } from "./trash.js";
import { filenameOf, readUpload } from "./upload.js";

// A new file for a photo (PXA-12): one edited elsewhere takes the place of its
// original and stays in its albums, with its tags and what was said about it.
//
//   PUT …/photos/assets/{ast}/original   the body is the file
//
// The new copies are written beside the old ones, then the rows change in one
// batch, then the old files go. At no moment is there no original.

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
  const name = filenameOf(request.headers) ?? row.original_name;
  const mime = typeOf(request.headers.get("content-type") ?? "", name);
  if (!mime || isVideoType(mime) !== isVideoType(row.mime)) return errorResponse("unsupported_media_type", "A photo is replaced by a photo, and a video by a video", 415, requestId);
  const bytes = await readUpload(request, requestId);
  if (bytes instanceof Response) return bytes;
  const [sha1, sha256] = await Promise.all([sha("SHA-1", bytes), sha("SHA-256", bytes)]);
  const same = await s.first<AssetRow>("photos_asset", { library_id: row.library_id, checksum_sha1: sha1 });
  if (same?.id === assetId) return successResponse({ asset: (await assetViews(s, [row], o.viewer))[0]!, duplicate: true } satisfies UploadedAsset, requestId);
  const taken = () => errorResponse("conflict", "This file could not be added to the library: it may be there already", 409, requestId);
  if (same) return taken();

  const now = Date.now();
  // A name of its own: the old file stays whole until the new one counts.
  const key = originalKey(assetId, row.taken_at, mime).replace(assetId, `${assetId}-${now.toString(36)}`);
  let stored: StoreResult;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, assetId, key, bytes, mime, requestId);
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, "Storage did not take the file", err.status, requestId);
    throw err;
  }
  if (stored.copies.length === 0) return errorResponse("under_replicated", "No copy could be written", 502, requestId);
  const old = await s.select<{ id: string; connection_id: string; path: string; size_bytes: number }>("photos_replica", { asset_id: assetId }, { columns: ["id", "connection_id", "path", "size_bytes"] });
  const verified = stored.copies.length;
  const written = stored.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: bytes.byteLength }));
  try {
    await s.atomically([
      s.deleteStatement("photos_replica", { asset_id: assetId }),
      s.updateStatement("photos_asset", { id: assetId }, {
        checksum_sha1: sha1, mime, kind: isVideoType(mime) ? "video" : isRawType(mime) ? "raw" : row.kind === "live" ? "live" : "image", size_bytes: bytes.byteLength, original_name: name,
        width: null, height: null, duration_ms: null, replica_state: verified >= stored.wanted ? "ok" : verified === 1 ? "last_copy" : "under", pipeline_state: "pending", updated_at: now,
      }),
      ...stored.copies.map((c) =>
        s.insertStatement("photos_replica", {
          id: newId("rep", now), asset_id: assetId, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum, checksum_kind: replicaChecksumKind(c.checksumKind),
          sha256, size_bytes: c.sizeBytes, state: "ok", verified_at: now, created_at: now,
        }),
      ),
      s.upsertStatement("photos_job", ["asset_id", "kind"], { asset_id: assetId, kind: PIPELINE, library_id: row.library_id, state: "pending", attempts: 0, reason: null, updated_at: now }),
      ...fileDeletes(s, old, now),
      // What models said about the old picture, and who was in it, is not true of the new one.
      ...aiResults(env, ctx).forgetStatements([assetId]),
      ...aiPeople(env, ctx).forgetStatements([{ id: assetId, library_id: row.library_id }], now),
      change(s, "asset", assetId, "upsert", now, row.library_id),
    ]);
  } catch (err) {
    // Not kept, so its files are not either. Where the batch did go through and
    // only its answer was lost, `deleteFiles` sees that the photo names them.
    await s.atomically(fileDeletes(s, written, now));
    if (/UNIQUE/i.test(String(err))) return taken();
    throw err;
  }
  await startPipeline(env, ctx.tenantId, assetId, now);
  wait(deleteFiles(env, ctx, s, 10, requestId));
  const [asset] = await assetViews(s, (await s.select<AssetRow>("photos_asset", { id: assetId })), o.viewer);
  return successResponse({ asset: { ...asset!, copies: { verified, wanted: stored.wanted } }, duplicate: false, failed: stored.failed } satisfies UploadedAsset, requestId);
}
