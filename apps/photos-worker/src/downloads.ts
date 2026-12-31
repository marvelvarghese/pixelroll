import type { DownloadPlan } from "@saas/contracts/photos";
import { extensionOf, offsetMinutes } from "@saas/media";
import { Albums, readableAssets, type IndexScope, type TenantContext } from "@saas/photos-db";
import { editedName, sourcesOf, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { mediaOf } from "./media.js";
import { ASSET_ID_RE, assetIdsOf, bodyOf, open, type Opened } from "./open.js";
import { pictureEditsOf } from "./picture-edits.js";
import { contentDisposition } from "./serve.js";
import { readFirst } from "./storage-client.js";
import { eachOnce, zipStream } from "./zip.js";

// Many originals at once, as ZIP files read from the user's storage while they
// are sent (PXA-12). A plan first, because one archive holds only so much:
//
//   POST …/photos/downloads:plan      {assetIds} or {albumId} → the archives to ask for
//   POST …/photos/downloads:archive   {assetIds, name?} → the ZIP
//
// share-visit.ts does the same for a shared link.

export const PLAN_RE = /^\/v1\/organizations\/([^/]+)\/photos\/downloads:plan$/;
export const ARCHIVE_RE = /^\/v1\/organizations\/([^/]+)\/photos\/downloads:archive$/;
/** One archive's most: a Worker reads each file with a request of its own, and spends time on every byte. */
export const ARCHIVE_FILES = 500;
export const ARCHIVE_BYTES = 2_000_000_000;
const PLAN_ASSETS = 10_000;

/** A photo with its video, when it is a live one from two files. */
export interface Bundle {
  row: AssetRow;
  clip: AssetRow | null;
}

export async function bundles(s: IndexScope, shown: AssetRow[]): Promise<Bundle[]> {
  // Of an edited photo the picture that was made, under the photo's name and time. Its original is had one by one.
  const edits = await pictureEditsOf(s, shown.map((r) => r.id));
  const rows = shown.map((r) => { const e = edits.get(r.id); return e ? { ...e.picture, original_name: editedName(r, e.picture), taken_at: r.taken_at, tz: r.tz } : r; });
  const media = await mediaOf(s, rows.map((r) => r.id));
  const clipIds = [...media.values()].map((m) => m.motion_asset_id).filter((c) => c !== null);
  const clips = new Map((clipIds.length ? await s.select<AssetRow>("photos_asset", { id: { in: clipIds } }) : []).map((c) => [c.id, c]));
  return rows.map((row) => ({ row, clip: clips.get(media.get(row.id)?.motion_asset_id ?? "") ?? null }));
}

const sizeOf = (b: Bundle) => b.row.size_bytes + (b.clip?.size_bytes ?? 0);

/** Splits photos into archives, in their order. A file larger than an archive's most gets one alone. */
export function split(all: Bundle[]): Bundle[][] {
  const out: Bundle[][] = [];
  let [files, bytes] = [Infinity, 0];
  for (const b of all) {
    const n = b.clip ? 2 : 1;
    if (files + n > ARCHIVE_FILES || bytes + sizeOf(b) > ARCHIVE_BYTES) {
      out.push([]);
      [files, bytes] = [0, 0];
    }
    out.at(-1)!.push(b);
    files += n;
    bytes += sizeOf(b);
  }
  return out;
}

export const planOf = (archives: Bundle[][]) => archives.map((a) => ({ count: a.length, sizeBytes: a.reduce((n, b) => n + sizeOf(b), 0) }));

/** An archive's ZIP: originals under their own names, so only for someone who may know what they say. */
export async function archive(env: Env, ctx: TenantContext, s: IndexScope, items: Bundle[], name: string, requestId: string): Promise<Response> {
  const files = items.flatMap(({ row, clip }) => {
    const still = row.original_name ?? `${row.id}${extensionOf(row.mime) || ".pxe"}`;
    const stem = still.replace(/\.[^.]*$/, "");
    return [{ row, name: still }, ...(clip ? [{ row: clip, name: `${stem}${extensionOf(clip.mime)}` }] : [])];
  });
  if (files.reduce((n, f) => n + f.row.size_bytes, 0) > 4_000_000_000) return errorResponse("payload_too_large", "That file is too large for an archive; download it alone", 413, requestId);
  const names = eachOnce(files.map((f) => f.name));
  const sources = await sourcesOf(s, files.map((f) => f.row.id));
  const body = zipStream(
    files.map(({ row }, i) => ({
      name: names[i]!,
      at: row.taken_at + (row.tz ? (offsetMinutes(row.tz) ?? 0) * 60_000 : 0),
      open: async () => {
        const from = sources.get(row.id)!;
        return from.replicas.length || from.shards ? ((await readFirst(env.STORAGE_HUB_WORKER!, ctx.tenantId, from, requestId)).body as ReadableStream<Uint8Array> | null) : null;
      },
    })),
  );
  return new Response(body, { headers: { "content-type": "application/zip", "content-disposition": contentDisposition("attachment", `${name}.zip`), "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

/** Every photo an album shows, in its order, a page at a time. */
export async function albumPhotos(env: Env, ctx: TenantContext, album: { id: string; sort: "asc" | "desc" }): Promise<AssetRow[]> {
  const out: AssetRow[] = [];
  const albums = new Albums(env, ctx);
  while (out.length < PLAN_ASSETS) {
    const last = out.at(-1);
    const page = await albums.assets<AssetRow>(album.id, { limit: 500, order: album.sort, after: last ? { takenAt: last.taken_at, id: last.id } : null });
    out.push(...page);
    if (page.length < 500) break;
  }
  return out;
}

/** Of these photos, those this person sees and that are not in the trash, in the order asked. */
async function mine(o: Opened, ids: string[]): Promise<AssetRow[]> {
  const rows = new Map((await readableAssets<AssetRow>(o.env, o.ctx, o.viewer, ids)).filter((r) => r.trashed_at === null).map((r) => [r.id, r]));
  return ids.map((id) => rows.get(id)).filter((r) => r !== undefined);
}

export async function handlePlan(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  let rows: AssetRow[];
  if (typeof b.albumId === "string" && b.assetIds === undefined) {
    const album = await new Albums(env, o.ctx).get(b.albumId, actorId);
    if (!album) return errorResponse("not_found", "No such album", 404, requestId);
    rows = await albumPhotos(env, o.ctx, album);
  } else {
    const ids = assetIdsOf(b.assetIds, PLAN_ASSETS);
    if (!ids?.length || b.albumId !== undefined) return errorResponse("validation_failed", `albumId, or assetIds: 1 to ${PLAN_ASSETS} asset ids`, 400, requestId);
    rows = await mine(o, ids);
  }
  const archives = split(await bundles(o.s, rows));
  const data: DownloadPlan = { archives: planOf(archives).map((p, i) => ({ ...p, assetIds: archives[i]!.map((x) => x.row.id) })) };
  return successResponse(data, requestId);
}

export async function handleArchive(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const b = await bodyOf(request);
  const ids = assetIdsOf(b.assetIds);
  if (!ids?.length || !ids.every((i) => ASSET_ID_RE.test(i))) return errorResponse("validation_failed", "assetIds: 1 to 500 asset ids, as downloads:plan gives them", 400, requestId);
  const rows = await mine(o, ids);
  if (rows.length === 0) return errorResponse("asset_not_found", "No such photos", 404, requestId);
  const parts = split(await bundles(o.s, rows));
  if (parts.length > 1) return errorResponse("payload_too_large", "More than one archive holds; ask downloads:plan how to split it", 413, requestId);
  const name = typeof b.name === "string" ? b.name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "").trim().slice(0, 100) : "";
  return archive(env, o.ctx, o.s, parts[0]!, name || "PixelRoll", requestId);
}
