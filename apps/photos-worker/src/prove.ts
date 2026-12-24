import type { PhotoProof } from "@saas/contracts/photos";
import { encryptedOf, readableAssets } from "@saas/photos-db";
import type { AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { assetIdsOf, bodyOf, open } from "./open.js";
import { prove, StorageCallError } from "./storage-client.js";

// POST …/photos/assets:prove {assetIds}: up to 20 (PXN-13). Is each of these
// stored as its rules ask, now? An app asks before the file on the phone goes.
// Only of photos in a library of theirs, or their own: whoever sees one through
// an album is not told how it is kept: that one is left out, as one that is not
// there is.

export const PROVE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets:prove$/;
const MOST = 20;

export async function handleProve(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const ids = assetIdsOf((await bodyOf(request)).assetIds, MOST);
  if (!ids?.length) return errorResponse("validation_failed", `assetIds: 1 to ${MOST} asset ids`, 400, requestId);
  const at = new Date().toISOString();
  // Asked again it is found out again: api-edge keeps no answer that says so.
  const answer = (proofs: PhotoProof[]): Response => {
    const res = successResponse({ proofs }, requestId);
    res.headers.set("cache-control", "no-store");
    return res;
  };
  const rows = (await readableAssets<AssetRow>(env, o.ctx, o.viewer, ids)).filter((r) => r.owner_id === actorId || o.viewer.libraries.has(r.library_id));
  const sealed = await encryptedOf(env, o.ctx, [...new Set(rows.map((r) => r.library_id))]);
  // The checksum of an encrypted photo is another file's than the one on the phone.
  const plain = rows.filter((r) => !sealed.get(r.library_id));
  try {
    const said = plain.length ? await prove(env.STORAGE_HUB_WORKER!, o.ctx.tenantId, plain.map((r) => r.id), requestId) : {};
    return answer(
      rows.flatMap((r): PhotoProof[] => {
        if (sealed.get(r.library_id)) return [{ assetId: r.id, at, proven: false, why: "encrypted" }];
        const p = said[r.id];
        return p ? [{ assetId: r.id, at, ...p, libraryId: r.library_id, sizeBytes: r.size_bytes, checksum: r.checksum_sha1 }] : [];
      }),
    );
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, "Could not ask the storage", err.status, requestId);
    throw err;
  }
}
