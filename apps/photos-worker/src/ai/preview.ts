import { indexScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "../env.js";
import { readFirst } from "../storage-client.js";

// The picture a model gets (ai-integrations decision 3): made from the photo's
// preview, never from its original. The query below can only name a derivative's
// copies, so there is no path from here to an original. The Images binding
// writes a new JPEG, which carries no EXIF: no place, no camera, no time.

/** The preview is missing for good (a video, a file we could not read), not for now. */
export class NoPreview extends Error {}

export async function previewJpeg(env: Env, ctx: TenantContext, assetId: string, size: number, requestId: string): Promise<Uint8Array> {
  if (!env.STORAGE_HUB_WORKER || !env.IMAGES) throw new Error("storage or Images is not bound");
  const s = indexScope(env, ctx);
  const preview = await s.first<{ id: string }>("photos_derivative", { asset_id: assetId, kind: "preview" });
  if (!preview) throw new NoPreview();
  const copies = await s.select<{ connection_id: string; path: string }>("photos_replica", { derivative_id: preview.id, state: "ok" }, { columns: ["connection_id", "path"] });
  if (copies.length === 0) throw new Error("no copy of the preview is reachable");
  const res = await readFirst(env.STORAGE_HUB_WORKER, ctx.tenantId, copies.map((c) => ({ connectionId: c.connection_id, path: c.path })), requestId, "background");
  const made = await env.IMAGES.input(res.body!).transform({ width: size, height: size, fit: "scale-down" }).output({ format: "image/jpeg", quality: 85 });
  return new Uint8Array(await made.response().arrayBuffer());
}
