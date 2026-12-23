import { indexScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { mediaOf, ofOldFile } from "../media.js";
import { readFirst } from "../storage-client.js";

// The picture a model gets (ai-integrations decision 3): made from the photo's
// preview, never from its original. The query below can only name a derivative's
// copies, so there is no path from here to an original. The Images binding
// writes a new JPEG, which carries no EXIF: no place, no camera, no time.

/** There is no preview: of a video, a file we could not read, or one that has just taken another's place, whose own run asks again. */
export class NoPreview extends Error {}

export async function previewJpeg(env: Env, ctx: TenantContext, assetId: string, size: number, requestId: string): Promise<Uint8Array> {
  if (!env.STORAGE_HUB_WORKER || !env.IMAGES) throw new Error("storage or Images is not bound");
  const s = indexScope(env, ctx);
  const [asset, media, preview] = await Promise.all([
    s.first<{ pipeline_state: string }>("photos_asset", { id: assetId }, { columns: ["pipeline_state"] }),
    mediaOf(s, [assetId]),
    s.first<{ id: string }>("photos_derivative", { asset_id: assetId, kind: "preview" }),
  ]);
  if (!asset || !preview || ofOldFile(asset.pipeline_state, media.get(assetId))) throw new NoPreview();
  const copies = await s.select<{ connection_id: string; path: string }>("photos_replica", { derivative_id: preview.id, state: "ok" }, { columns: ["connection_id", "path"] });
  if (copies.length === 0) throw new Error("no copy of the preview is reachable");
  const res = await readFirst(env.STORAGE_HUB_WORKER, ctx.tenantId, { replicas: copies.map((c) => ({ connectionId: c.connection_id, path: c.path })) }, requestId, "background");
  const made = await env.IMAGES.input(res.body!).transform({ width: size, height: size, fit: "scale-down" }).output({ format: "image/jpeg", quality: 85 });
  return new Uint8Array(await made.response().arrayBuffer());
}
