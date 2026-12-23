import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { bucketOf, contextForTenant, indexScope, newId, type IndexScope } from "@saas/photos-db";
import { enqueueAi } from "./ai/enqueue.js";
import { bucketOf, contextForTenant, indexScope, newId, type IndexScope, replicaChecksumKind } from "@saas/photos-db";
import type { Env } from "./env.js";
import { EXIF_SCAN_BYTES, readExif, takenAtMs, type Exif } from "./exif.js";
import { putObject, readFirst } from "./storage-client.js";

// The asset pipeline (design §1.5, PX-14), one Workflow instance per asset:
//   load   → the asset and its verified original copies
//   derive → read the original (first replica to answer), EXIF, a thumbnail
//            and a preview through the Images binding, and write both to
//            `.photos/<asset>/` on every connection that holds the original
//   commit → metadata, derivative and replica rows, bucket counts, change feed
//   ai     → queues AI tasks, if the library opted in (ai/enqueue.ts)
// Each step is durable: a retry resumes after the last finished step. Nothing
// is stored on platform storage; derived files live beside the original.

export interface PipelineParams {
  tenantId: string;
  assetId: string;
}

export const DERIVATIVES = [
  { kind: "thumb", size: 250, quality: 75 },
  { kind: "preview", size: 1440, quality: 82 },
] as const;

interface AssetRow {
  id: string;
  library_id: string;
  kind: string;
  mime: string;
  taken_at: number;
  pipeline_state: string;
}

interface Loaded {
  asset: AssetRow;
  replicas: { connectionId: string; path: string }[];
}

interface Derived {
  exif: Exif | null;
  width: number | null;
  height: number | null;
  files: { kind: string; mime: string; width: number; height: number; sizeBytes: number; copies: { connectionId: string; path: string; providerChecksum: string | null; checksumKind: string }[] }[];
}

const isImage = (mime: string) => /^image\/(jpeg|png|webp|heic|heif|avif|gif|tiff)$/.test(mime);

async function scopeFor(env: Env, tenantId: string): Promise<IndexScope> {
  const ctx = await contextForTenant(env, tenantId, "workflow:asset-pipeline");
  if (!ctx) throw new Error(`no tenant ${tenantId}`);
  return indexScope(env, ctx);
}

export async function loadStep(env: Env, p: PipelineParams): Promise<Loaded | null> {
  const s = await scopeFor(env, p.tenantId);
  const asset = await s.first<AssetRow>("photos_asset", { id: p.assetId });
  if (!asset || asset.pipeline_state === "done") return null;
  const reps = await s.select<{ connection_id: string; path: string }>("photos_replica", { asset_id: p.assetId, state: "ok" }, { columns: ["connection_id", "path"] });
  await s.update("photos_asset", { id: p.assetId }, { pipeline_state: "running", updated_at: Date.now() });
  return { asset, replicas: reps.map((r) => ({ connectionId: r.connection_id, path: r.path })) };
}

export async function deriveStep(env: Env, p: PipelineParams, loaded: Loaded, requestId: string): Promise<Derived> {
  const out: Derived = { exif: null, width: null, height: null, files: [] };
  if (!isImage(loaded.asset.mime) || loaded.replicas.length === 0 || !env.STORAGE_HUB_WORKER || !env.IMAGES) return out;
  const res = await readFirst(env.STORAGE_HUB_WORKER, p.tenantId, loaded.replicas, requestId);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (loaded.asset.mime === "image/jpeg") out.exif = readExif(bytes.subarray(0, EXIF_SCAN_BYTES));
  const info = await env.IMAGES.info(new Blob([bytes]).stream());
  if ("width" in info) {
    out.width = info.width;
    out.height = info.height;
  }
  for (const d of DERIVATIVES) {
    const r = await env.IMAGES.input(new Blob([bytes]).stream())
      .transform({ width: d.size, height: d.size, fit: "scale-down" })
      .output({ format: "image/webp", quality: d.quality });
    const file = new Uint8Array(await r.response().arrayBuffer());
    const dims = await env.IMAGES.info(new Blob([file]).stream());
    const copies = [];
    for (const rep of loaded.replicas) {
      const stored = await putObject(env.STORAGE_HUB_WORKER, p.tenantId, rep.connectionId, `.photos/${p.assetId}/${d.kind}.webp`, file, "image/webp", requestId);
      copies.push({ connectionId: rep.connectionId, path: stored.path, providerChecksum: stored.providerChecksum, checksumKind: stored.checksumKind });
    }
    out.files.push({ kind: d.kind, mime: "image/webp", width: "width" in dims ? dims.width : d.size, height: "height" in dims ? dims.height : d.size, sizeBytes: file.byteLength, copies });
  }
  return out;
}

export async function commitStep(env: Env, p: PipelineParams, loaded: Loaded, d: Derived, now = Date.now()): Promise<{ takenAt: number; derivatives: number }> {
  const s = await scopeFor(env, p.tenantId);
  const takenAt = takenAtMs(d.exif, loaded.asset.taken_at);
  const stmts: D1PreparedStatement[] = [];
  const patch: Record<string, string | number | null> = { pipeline_state: "done", updated_at: now, taken_at: takenAt };
  if (d.width) patch.width = d.width;
  if (d.height) patch.height = d.height;
  if (d.exif) patch.exif = JSON.stringify(d.exif);
  if (d.exif?.gps) {
    patch.geo_lat = d.exif.gps.lat;
    patch.geo_lon = d.exif.gps.lon;
  }
  if (d.exif?.offsetTimeOriginal) patch.tz = d.exif.offsetTimeOriginal;
  stmts.push(s.updateStatement("photos_asset", { id: p.assetId }, patch));

  // A changed capture time can move the asset to another month bucket.
  const before = bucketOf(loaded.asset.taken_at);
  const after = bucketOf(takenAt);
  if (before !== after) stmts.push(...bucketMove(s, loaded.asset.library_id, before, after));

  for (const f of d.files) {
    const drv = newId("drv", now);
    stmts.push(s.insertStatement("photos_derivative", { id: drv, asset_id: p.assetId, kind: f.kind, mime: f.mime, width: f.width, height: f.height, size_bytes: f.sizeBytes, created_at: now }));
    for (const c of f.copies) {
      stmts.push(
        s.insertStatement("photos_replica", {
          id: newId("rep", now),
          derivative_id: drv,
          connection_id: c.connectionId,
          path: c.path,
          provider_checksum: c.providerChecksum,
          checksum_kind: replicaChecksumKind(c.checksumKind),
          size_bytes: f.sizeBytes,
          state: "ok",
          verified_at: now,
          created_at: now,
        }),
      );
    }
  }
  stmts.push(s.insertStatement("photos_change", { id: newId("chg", now), library_id: loaded.asset.library_id, entity: "asset", entity_id: p.assetId, op: "upsert", at: now }));
  await s.atomically(stmts);
  return { takenAt, derivatives: d.files.length };
}

/** Statements moving one asset from one month bucket to another. */
export function bucketMove(s: IndexScope, libraryId: string, from: string, to: string): D1PreparedStatement[] {
  return [s.bucketDelta(libraryId, from, -1), s.bucketDelta(libraryId, to, 1)];
}

export class AssetPipeline extends WorkflowEntrypoint<Env, PipelineParams> {
  async run(event: WorkflowEvent<PipelineParams>, step: WorkflowStep) {
    const p = event.payload;
    const requestId = `wf_${event.instanceId}`;
    const loaded = await step.do("load", () => loadStep(this.env, p));
    if (!loaded) return { assetId: p.assetId, skipped: true };
    const derived = await step.do("derive", { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" } }, () => deriveStep(this.env, p, loaded, requestId));
    const committed = await step.do("commit", () => commitStep(this.env, p, loaded, derived));
    // The photo is done; trouble here must not say otherwise.
    await step.do("ai", () => enqueueAi(this.env, p.tenantId, p.assetId)).catch(() => []);
    return { assetId: p.assetId, ...committed };
  }
}
