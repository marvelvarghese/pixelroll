import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { enqueueAi } from "./ai/enqueue.js";
import { readMetadata, type MediaMetadata } from "@saas/media";
import { bucketOf, contextForTenant, controlScope, indexScope, newId, replicaChecksumKind, type IndexScope, type TenantContext } from "@saas/photos-db";
import { editsOf, overlay, placing, withEdits } from "./edits.js";
import { makeClip, makeStills, needsClip, type MadeFile, type NoStill } from "./derive.js";
import type { Env } from "./env.js";
import { monthFolder } from "./original-key.js";
import { photosOfPictures } from "./picture-edits.js";
import { pairLivePhoto } from "./live.js";
import { sourcesOf } from "./assets.js";
import { storedOriginal, type Original } from "./original.js";
import { putObject, type Sources } from "./storage-client.js";
import { ensureTags, tagName } from "./tags.js";
import { fileDeletes } from "./trash.js";

// The asset pipeline (photos-api design §4), one Workflow instance per asset:
//   load     → the asset and its verified original copies
//   metadata → what the file says about itself, from a few ranged reads
//   stills   → a thumbnail and a preview, or an icon and why
//   clip     → for a short video a browser may not play, a preview it can
//   commit   → metadata, derivative and replica rows, bucket counts, the change
//   ai       → queues AI tasks, if the library opted in (ai/enqueue.ts)
//   pair     → a Live Photo's still and video become one item
// Each step is durable: a retry resumes after the last finished one, and any
// step may run twice. Made files are written to `.photos/<asset>/` on every
// connection that holds the original; nothing is kept on platform storage.
// When a step gives up, `fail` records why, and the file can be run again
// (jobs.ts).

export const PIPELINE = "pipeline";

export interface PipelineParams {
  tenantId: string;
  assetId: string;
}

interface AssetRow {
  id: string;
  library_id: string;
  owner_id: string;
  kind: string;
  mime: string;
  size_bytes: number;
  taken_at: number;
  tz: string | null;
  checksum_sha1: string;
}

export interface Loaded {
  asset: AssetRow;
  /** Connections that what is made of it is written to. */
  beside: string[];
}

export interface WrittenFile {
  kind: MadeFile["kind"];
  mime: string;
  width: number;
  height: number;
  sizeBytes: number;
  copies: { connectionId: string; path: string; providerChecksum: string | null; checksumKind: string }[];
}

export interface StillsResult {
  still: "ready" | "icon";
  reason: NoStill | null;
  /** The picture's size as Images saw it, for a file whose own words left it out. */
  width: number | null;
  height: number | null;
  files: WrittenFile[];
}

async function scopeFor(env: Env, tenantId: string): Promise<IndexScope> {
  const ctx = await contextForTenant(env, tenantId, "workflow:asset-pipeline");
  if (!ctx) throw new Error(`no tenant ${tenantId}`);
  return indexScope(env, ctx);
}

/** Where what is made of a photo goes: beside its copies, or where some of its shards are. */
export const besideOf = ({ replicas, shards }: Sources): string[] => [...new Set((replicas.length ? replicas : (shards?.pieces.slice(0, 2) ?? [])).map((r) => r.connectionId))];

/**
 * Of those connections, the ones that may be written to; where there is none, as
 * for a photo taken in on a connection that only reads, one that may (PXM-1).
 */
export async function writable(env: Env, ctx: TenantContext, beside: string[]): Promise<string[]> {
  const conns = await controlScope(env, ctx).select<{ id: string; role: string; priority: number }>("storage_connection", { state: "active", mode: { in: ["rw", "append"] } }, { columns: ["id", "role", "priority"], orderBy: [["priority", "desc"], ["id", "asc"]] });
  const can = beside.filter((id) => conns.some((c) => c.id === id));
  if (can.length) return can;
  const other = conns.find((c) => c.role === "primary") ?? conns.find((c) => c.role === "backup") ?? conns[0];
  // None at all: the first refusal says so.
  return other ? [other.id] : beside;
}

/** Null when there is nothing to do: the asset is gone, or this already ran to its end. */
export async function loadStep(env: Env, p: PipelineParams, now = Date.now()): Promise<Loaded | null> {
  const s = await scopeFor(env, p.tenantId);
  const asset = await s.first<AssetRow>("photos_asset", { id: p.assetId, pipeline_state: { not: "done" } });
  if (!asset) return null;
  if (await s.first("photos_asset_encryption", { asset_id: p.assetId }, { columns: ["asset_id"] })) {
    // Nothing can be made of it here. Its thumbnails come from people's apps
    // (encryption.ts). It is here because one was lost: that one is forgotten.
    const made = await s.select<{ id: string; kind: string }>("photos_derivative", { asset_id: p.assetId }, { columns: ["id", "kind"] });
    const there = new Set((await s.select<{ derivative_id: string }>("photos_replica", { derivative_id: { in: made.map((d) => d.id) }, state: "ok" }, { columns: ["derivative_id"] })).map((r) => r.derivative_id));
    const lost = made.filter((d) => !there.has(d.id));
    const still = made.some((d) => d.kind === "thumb" && there.has(d.id)) ? "ready" : "icon";
    await s.atomically([
      ...(await derivativeRows(s, p.assetId, lost.map((d) => d.kind), [], now)),
      s.updateStatement("photos_asset", { id: p.assetId }, { pipeline_state: "done", updated_at: now }),
      s.upsertStatement("photos_asset_media", ["asset_id"], { asset_id: p.assetId, library_id: asset.library_id, still, reason: still === "icon" ? "encrypted" : null, processed_at: now }),
      s.deleteStatement("photos_job", { asset_id: p.assetId, kind: PIPELINE }),
    ]);
    return null;
  }
  const { replicas, shards } = (await sourcesOf(s, [p.assetId])).get(p.assetId)!;
  const job = await s.first<{ attempts: number }>("photos_job", { asset_id: p.assetId, kind: PIPELINE });
  await s.atomically([
    s.updateStatement("photos_asset", { id: p.assetId }, { pipeline_state: "running" }),
    s.upsertStatement("photos_job", ["asset_id", "kind"], { asset_id: p.assetId, kind: PIPELINE, library_id: asset.library_id, state: "running", attempts: (job?.attempts ?? 0) + 1, reason: null, updated_at: now }),
  ]);
  return { asset, beside: await writable(env, s.ctx, besideOf({ replicas, ...(shards ? { shards } : {}) })) };
}

/** Looked up at each step: a photo can be cut into shards, or a copy moved, while this runs. */
async function originalOf(env: Env, p: PipelineParams, l: Loaded, requestId: string): Promise<Original> {
  const from = (await sourcesOf(await scopeFor(env, p.tenantId), [p.assetId])).get(p.assetId)!;
  if (from.replicas.length === 0 && !from.shards) throw new Error("no copy is reachable");
  return storedOriginal(env, p.tenantId, from, l.asset.size_bytes, l.asset.mime, requestId);
}

export async function metadataStep(env: Env, p: PipelineParams, l: Loaded, requestId: string): Promise<MediaMetadata | null> {
  return readMetadata((await originalOf(env, p, l, requestId)).source, l.asset.mime);
}

/** Where a file made before is on each connection, by kind: run again, the new one is written over it. */
async function madeBefore(env: Env, p: PipelineParams): Promise<(kind: string, connectionId: string) => string | undefined> {
  const s = await scopeFor(env, p.tenantId);
  const made = await s.select<{ id: string; kind: string }>("photos_derivative", { asset_id: p.assetId }, { columns: ["id", "kind"] });
  const copies = made.length ? await s.select<{ derivative_id: string; connection_id: string; path: string }>("photos_replica", { derivative_id: { in: made.map((d) => d.id) } }, { columns: ["derivative_id", "connection_id", "path"] }) : [];
  return (kind, connectionId) => copies.find((c) => c.connection_id === connectionId && made.some((d) => d.id === c.derivative_id && d.kind === kind))?.path;
}

const store = (env: Env, p: PipelineParams, l: Loaded, files: MadeFile[], requestId: string): Promise<WrittenFile[]> => writeMade(env, p, l.beside, files, requestId);

/** Writes made files on these connections, beside every copy of the original. One copy written is enough to go on. */
export async function writeMade(env: Env, p: PipelineParams, beside: string[], files: { kind: MadeFile["kind"]; mime: string; width: number; height: number; bytes: Uint8Array }[], requestId: string): Promise<WrittenFile[]> {
  const out: WrittenFile[] = [];
  const before = await madeBefore(env, p);
  for (const f of files) {
    const key = `.photos/${p.assetId}/${f.kind}${f.mime === "video/mp4" ? ".mp4" : f.mime === "image/webp" ? ".webp" : ".pxe"}`;
    const copies: WrittenFile["copies"] = [];
    let failed: unknown;
    for (const connectionId of beside) {
      try {
        const s = await putObject(env.STORAGE_HUB_WORKER!, p.tenantId, connectionId, key, f.bytes, f.mime, requestId, "background", before(f.kind, connectionId));
        copies.push({ connectionId, path: s.path, providerChecksum: s.providerChecksum, checksumKind: s.checksumKind });
      } catch (err) {
        failed = err;
      }
    }
    if (copies.length === 0) throw failed;
    out.push({ kind: f.kind, mime: f.mime, width: f.width, height: f.height, sizeBytes: f.bytes.byteLength, copies });
  }
  return out;
}

export async function stillsStep(env: Env, p: PipelineParams, l: Loaded, meta: MediaMetadata | null, requestId: string): Promise<StillsResult> {
  const made = await makeStills(env, await originalOf(env, p, l, requestId), meta);
  if (made.still === "icon") return { still: "icon", reason: made.reason, width: null, height: null, files: [] };
  return { still: "ready", reason: null, width: made.width || null, height: made.height || null, files: await store(env, p, l, made.files, requestId) };
}

export async function clipStep(env: Env, p: PipelineParams, l: Loaded, meta: MediaMetadata, requestId: string): Promise<WrittenFile | null> {
  const clip = await makeClip(env, await originalOf(env, p, l, requestId), meta);
  return clip ? (await store(env, p, l, [clip], requestId))[0]! : null;
}

/** What is kept of a file's own words as `exif`; the rest has columns, or is only needed while the pipeline runs. */
function exifOf(m: MediaMetadata): Record<string, unknown> {
  const elsewhere = new Set<string>(["container", "kind", "width", "height", "durationMs", "takenAt", "subSecond", "contentId", "motion", "previews", "bitmap"] satisfies (keyof MediaMetadata)[]);
  return Object.fromEntries(Object.entries(m).filter(([k]) => !elsewhere.has(k)));
}

/**
 * What a photo is now known to be, as columns: what its file says, and over
 * that what a person changed by hand.
 */
async function described(s: IndexScope, asset: AssetRow, meta: MediaMetadata | null): Promise<{ columns: Record<string, string | number | null>; takenAt: number; gps: { lat: number; lon: number } | null | undefined }> {
  const edits = (await editsOf(s, [asset.id])).get(asset.id);
  const said = overlay(edits, meta);
  const takenAt = said.takenAt ?? asset.taken_at;
  const columns = {
    taken_at: takenAt,
    ...(meta ? { exif: JSON.stringify(withEdits(exifOf(meta), edits ?? {})) } : {}),
    ...(meta?.width && meta.height ? { width: meta.width, height: meta.height } : {}),
    ...(meta?.durationMs ? { duration_ms: meta.durationMs } : {}),
    ...(said.tz ? { tz: said.tz } : {}),
    ...(said.gps === undefined ? {} : { geo_lat: said.gps?.lat ?? null, geo_lon: said.gps?.lon ?? null }),
  };
  return { columns, takenAt, gps: said.gps };
}

export async function commitStep(env: Env, p: PipelineParams, l: Loaded, meta: MediaMetadata | null, stills: StillsResult, clip: WrittenFile | null, now = Date.now()): Promise<{ takenAt: number; derivatives: number } | null> {
  const s = await scopeFor(env, p.tenantId);
  const files = clip ? [...stills.files, clip] : stills.files;
  const asset = await s.first<AssetRow>("photos_asset", { id: p.assetId });
  if (asset?.checksum_sha1 !== l.asset.checksum_sha1) {
    // Deleted for good, or given another file, since this began. What was made
    // is of a file that is gone; a new file's own run writes over it.
    if (!asset) await s.atomically(fileDeletes(s, files.flatMap((f) => f.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: f.sizeBytes }))), now));
    return null;
  }
  const video = asset.mime.startsWith("video/");
  const { columns, takenAt, gps } = await described(s, asset, meta);
  const seen = stills.width && stills.height ? { width: stills.width, height: stills.height } : {};
  const patch = { ...seen, ...columns, ...(asset.kind !== "raw" && meta?.motion ? { kind: "live" } : {}), pipeline_state: "done", updated_at: now };
  // A file's own keywords become its owner's tags, the first time it is read:
  // a tag taken off later stays off.
  // One with no folder was read before there were tags.
  const [read, folder] = await Promise.all([s.first("photos_asset_media", { asset_id: p.assetId, processed_at: { not: null } }, { columns: ["asset_id"] }), s.first("photos_asset_folder", { asset_id: p.assetId })]);
  const first = !read || !folder;
  const words = first ? (meta?.keywords ?? []).map(tagName).filter((w) => w !== null).slice(0, 50) : [];
  const tags = await ensureTags(s, asset.owner_id, words, now);
  const stmts: D1PreparedStatement[] = [
    s.updateStatement("photos_asset", { id: p.assetId }, patch),
    s.upsertStatement("photos_asset_media", ["asset_id"], {
      asset_id: p.assetId, library_id: asset.library_id, still: stills.still, reason: stills.reason, playback: video ? (clip ? "preview" : "original") : null,
      content_id: meta?.contentId ?? null, motion_offset: meta?.motion?.offset ?? null, motion_length: meta?.motion?.length ?? null, processed_at: now,
    }),
    s.deleteStatement("photos_job", { asset_id: p.assetId, kind: PIPELINE }),
  ];
  if (gps !== undefined) stmts.push(await placing(s, p.assetId, asset.library_id, gps));
  if (!folder) stmts.push(s.insertStatement("photos_asset_folder", { asset_id: p.assetId, library_id: asset.library_id, folder: monthFolder(asset.taken_at) }));
  if (tags.length) stmts.push(s.insertManyStatement("photos_asset_tag", tags.map((t) => ({ tag_id: t.id, asset_id: p.assetId, added_at: now })), { skip: true }));
  // A changed capture time can move the asset to another month.
  for (const bucket of new Set([bucketOf(asset.taken_at), bucketOf(takenAt)])) stmts.push(s.bucketRecount(asset.library_id, bucket));

  // Run again, the new files take the old ones' place.
  stmts.push(...(await derivativeRows(s, p.assetId, ["thumb", "preview", "video_preview"], files, now)));
  // Too much for the services here, not for an agent's ffmpeg (media-jobs.ts). A lease from before is of another file.
  if (video && stills.still === "icon" && (stills.reason === "too_large" || stills.reason === "too_long")) {
    stmts.push(s.upsertStatement("photos_media_job", ["asset_id"], { asset_id: p.assetId, library_id: asset.library_id, state: "pending", attempts: 0, reason: null, lease: null, lease_until: null, updated_at: now }));
  } else stmts.push(s.deleteStatement("photos_media_job", { asset_id: p.assetId }));
  stmts.push(...(await told(s, asset, now)));
  await s.atomically(stmts);
  return { takenAt, derivatives: files.length };
}

/** The apps hear of it. Where it is the picture of an edited photo, the photo is what they show: its size and its small pictures are that one's. */
async function told(s: IndexScope, asset: AssetRow, now: number): Promise<D1PreparedStatement[]> {
  const photo = (await photosOfPictures(s, [asset.id])).get(asset.id);
  return [asset.id, ...(photo ? [photo] : [])].map((id) => s.insertStatement("photos_change", { id: newId("chg", now), library_id: asset.library_id, entity: "asset", entity_id: id, op: "upsert", at: now }));
}

/**
 * The rows of made files. Made again, they take the place of the old ones of
 * these kinds; those that no new one was written over (a picture could be made
 * before, and now cannot) go too.
 */
export async function derivativeRows(s: IndexScope, assetId: string, kinds: string[], files: WrittenFile[], now: number): Promise<D1PreparedStatement[]> {
  const stmts: D1PreparedStatement[] = [];
  const old = await s.select<{ id: string }>("photos_derivative", { asset_id: assetId, kind: { in: kinds } }, { columns: ["id"] });
  if (old.length) {
    const ids = { in: old.map((d) => d.id) };
    const rewritten = new Set(files.flatMap((f) => f.copies.map((c) => `${c.connectionId} ${c.path}`)));
    const copies = await s.select<{ connection_id: string; path: string; size_bytes: number }>("photos_replica", { derivative_id: ids }, { columns: ["connection_id", "path", "size_bytes"] });
    stmts.push(...fileDeletes(s, copies.filter((c) => !rewritten.has(`${c.connection_id} ${c.path}`)), now));
    stmts.push(s.deleteStatement("photos_replica", { derivative_id: ids }), s.deleteStatement("photos_derivative", { id: ids }));
  }
  for (const f of files) {
    const drv = newId("drv", now);
    stmts.push(s.insertStatement("photos_derivative", { id: drv, asset_id: assetId, kind: f.kind, mime: f.mime, width: f.width, height: f.height, size_bytes: f.sizeBytes, created_at: now }));
    for (const c of f.copies) {
      stmts.push(
        s.insertStatement("photos_replica", {
          id: newId("rep", now), derivative_id: drv, connection_id: c.connectionId, path: c.path, provider_checksum: c.providerChecksum,
          checksum_kind: replicaChecksumKind(c.checksumKind), size_bytes: f.sizeBytes, state: "ok", verified_at: now, created_at: now,
        }),
      );
    }
  }
  return stmts;
}

const STORAGE_CODE_RE = /storage-hub: (\w+)/;
/** Why the pipeline gave up, in our words: a provider's message can hold a path or an address. */
function reasonOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code.slice(0, 60);
  if (typeof code === "number") return `media_${code}`;
  // An error that crossed a step boundary keeps only its text.
  return STORAGE_CODE_RE.exec(String(err))?.[1] ?? "internal_error";
}

/**
 * Gives up on a file's pictures, not on what it says: a photo keeps its date and
 * place while the media service is down. Pictures there was no room for are
 * tried again every day for as long as it takes: the file is not at fault.
 */
export async function failStep(env: Env, p: PipelineParams, l: Loaded, err: unknown, meta: MediaMetadata | null = null, now = Date.now()): Promise<void> {
  const s = await scopeFor(env, p.tenantId);
  const asset = await s.first<AssetRow>("photos_asset", { id: p.assetId });
  // Deleted, or given another file, whose own run says how it went.
  if (asset?.checksum_sha1 !== l.asset.checksum_sha1) return;
  const { columns, takenAt, gps } = await described(s, asset, meta);
  const months = new Set([bucketOf(asset.taken_at), bucketOf(takenAt)]);
  const reason = reasonOf(err);
  await s.atomically([
    s.updateStatement("photos_asset", { id: p.assetId, pipeline_state: { not: "done" } }, { ...columns, pipeline_state: "failed", updated_at: now }),
    ...[...months].map((m) => s.bucketRecount(asset.library_id, m)),
    ...(gps === undefined ? [] : [await placing(s, p.assetId, asset.library_id, gps)]),
    s.updateStatement("photos_job", { asset_id: p.assetId, kind: PIPELINE }, { state: "failed", reason, updated_at: now, ...(reason === "quota_exceeded" ? { attempts: 0 } : {}) }),
    ...(await told(s, asset, now)),
  ]);
}

const RETRY = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "5 minutes" } as const;

export class AssetPipeline extends WorkflowEntrypoint<Env, PipelineParams> {
  async run(event: WorkflowEvent<PipelineParams>, step: WorkflowStep) {
    const p = event.payload;
    const requestId = `wf_${event.instanceId}`;
    const loaded = await step.do("load", () => loadStep(this.env, p));
    if (!loaded) return { assetId: p.assetId, skipped: true };
    let meta: MediaMetadata | null = null;
    try {
      meta = await step.do("metadata", RETRY, () => metadataStep(this.env, p, loaded, requestId));
      const stills = await step.do("stills", RETRY, () => stillsStep(this.env, p, loaded, meta, requestId));
      // Without its preview a video still plays from the original, so this never fails the rest.
      const about = meta;
      const clip = about && loaded.asset.mime.startsWith("video/") && needsClip(loaded.asset.size_bytes, about) ? await step.do("clip", RETRY, () => clipStep(this.env, p, loaded, about, requestId)).catch(() => null) : null;
      const committed = await step.do("commit", RETRY, () => commitStep(this.env, p, loaded, meta, stills, clip));
      if (!committed) return { assetId: p.assetId, skipped: true };
      // The photo is done; trouble here must not say otherwise.
      await step.do("ai", () => enqueueAi(this.env, p.tenantId, p.assetId)).catch(() => []);
      if (meta?.contentId) await step.do("pair", RETRY, async () => pairLivePhoto(await scopeFor(this.env, p.tenantId), p.assetId));
      return { assetId: p.assetId, ...committed };
    } catch (err) {
      await step.do("fail", () => failStep(this.env, p, loaded, err, meta));
      throw err;
    }
  }
}
