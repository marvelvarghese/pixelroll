import type { LockedFiles } from "@saas/contracts/photos";
import { aiPeople, aiResults, AssetQuery, bucketOf, contextForTenant, controlScope, editableAssets, editingOf, filesLeft, indexScope, type IndexScope, isAdopted, listTenantIds, newId, noteMadeStatement, type TenantContext } from "@saas/photos-db";
import { assetViews, type AssetRow } from "./assets.js";
import type { Env } from "./env.js";
import { albumAssetId, changes } from "./changes.js";
import { emit } from "./events.js";
import { errorResponse, successResponse } from "./http.js";
import { mediaOf } from "./media.js";
import { assetIdsOf, badCursor, bodyOf, cursorAfter, iso, open, pageResponse, readCursor, type Opened } from "./open.js";
import { pictureIdsOf } from "./picture-edits.js";
import { leaving } from "./stacks.js";
import { askKeeper } from "./placement.js";
import { deleteObject, StorageCallError } from "./storage-client.js";
import { assetChanges } from "./tags.js";

// The trash (PXA-12). A photo in it is out of the timeline, albums and links,
// with its files as they were; 30 days later, or when a person says so, it is
// deleted: its rows at once, and its files on the user's storage right after.
// What was made from it (thumbnails) is deleted there, each noted in
// `photos_file_delete` until the provider has done it. The photo's own files are
// moved to the trash folder of the storage they are on and stay there for some
// days more (`photos_trash_file`; storage-hub-worker, src/trash.ts).
//
//   POST …/photos/assets:trash | :restore | :delete   {assetIds}, and for :delete {deleteFilesNow?}
//   GET  …/photos/trash                               ?cursor=
//   POST …/photos/trash:empty | trash:restore        {deleteFilesNow?} for :empty
//
// Only what is in the trash can be deleted for good, and only by whoever
// added it or the owner of its library: an editor can put it in the trash, where
// they can still take it out again.

export const TRASH_ACT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets:(trash|restore|delete)$/;
export const TRASH_RE = /^\/v1\/organizations\/([^/]+)\/photos\/trash$/;
export const TRASH_ALL_RE = /^\/v1\/organizations\/([^/]+)\/photos\/trash:(empty|restore)$/;
const PAGE = 200;
/** Photos deleted in one request or batch. */
const BATCH = 100;
export const TRASH_DAYS = 30;
const RETRY_MS = 60 * 60_000;
const ATTEMPTS = 30;
/**
 * A photo being deleted has a number up to this in `trashed_at`, picked by
 * whoever deletes it: a claim nobody else holds, and too old to be a time.
 * Restoring takes only photos with a time, so one is restored or deleted,
 * never both.
 */
const CLAIMS = 1_000_000_000;
/** A claim this old was left by a delete that stopped half way. */
const STALE_MS = 60 * 60_000;

/** Whether this person may do what cannot be undone to a photo they may change. */
export const mayErase = (o: Opened, r: { owner_id: string; library_id: string }): boolean => r.owner_id === o.viewer.userId || o.viewer.libraries.get(r.library_id) === "owner";

interface Slim {
  id: string;
  library_id: string;
  owner_id: string;
  taken_at: number;
}

/** Live photos' videos go where their stills go, and the pictures of edited photos with them; one that another photo still has stays. */
async function withClips<T extends Slim>(s: IndexScope, rows: T[]): Promise<Slim[]> {
  const clips = [...(await mediaOf(s, rows.map((r) => r.id))).values()].map((m) => m.motion_asset_id).filter((c) => c !== null);
  const going = new Set(rows.map((r) => r.id));
  const kept = new Set((clips.length ? await s.select<{ asset_id: string; motion_asset_id: string }>("photos_asset_media", { motion_asset_id: { in: clips } }, { columns: ["asset_id", "motion_asset_id"] }) : []).filter((m) => !going.has(m.asset_id)).map((m) => m.motion_asset_id));
  const behind = [...clips.filter((c) => !kept.has(c)), ...(await pictureIdsOf(s, rows.map((r) => r.id)))];
  const more = behind.length ? await s.select<Slim>("photos_asset", { id: { in: behind } }, { columns: ["id", "library_id", "owner_id", "taken_at"] }) : [];
  return [...new Map([...rows, ...more].map((r) => [r.id, { id: r.id, library_id: r.library_id, owner_id: r.owner_id, taken_at: r.taken_at }])).values()];
}

const recounts = (s: IndexScope, rows: Slim[]) => [...new Set(rows.map((r) => `${r.library_id} ${bucketOf(r.taken_at)}`))].map((m) => s.bucketRecount(...(m.split(" ") as [string, string])));

/** Answers the ids of the photos that are now where they were to go. `why`, when it was not a person who asked. */
export async function move(o: Pick<Opened, "env" | "ctx" | "s" | "requestId">, rows: Slim[], trashed: boolean, why?: string): Promise<string[]> {
  const now = Date.now();
  const all = await withClips(o.s, rows);
  if (all.length === 0) return [];
  await o.s.atomically([
    o.s.updateStatement("photos_asset", { id: { in: all.map((r) => r.id) }, trashed_at: trashed ? null : { gt: CLAIMS } }, { trashed_at: trashed ? now : null, updated_at: now }),
    ...recounts(o.s, all),
    ...assetChanges(o.s, all, now),
  ]);
  const ids = { in: rows.map((r) => r.id) };
  const moved = (await o.s.select<{ id: string }>("photos_asset", { id: ids, trashed_at: trashed ? { gt: CLAIMS } : null }, { columns: ["id"] })).map((r) => r.id);
  if (moved.length === 0) return [];
  await emit(o.env, o.ctx, trashed ? "photos.asset.trashed" : "photos.asset.restored", { kind: "photos_asset", id: moved[0]! }, { assetIds: moved, ...(why ? { why } : {}) }, o.requestId);
  return moved;
}

interface File {
  connection_id: string;
  path: string;
  size_bytes: number;
}

/** Notes files to delete from the user's storage; `deleteFiles` does it. */
export function fileDeletes(s: IndexScope, files: File[], now: number): D1PreparedStatement[] {
  return files.length ? [s.insertManyStatement("photos_file_delete", files.map((f) => ({ id: newId("fdl", now), connection_id: f.connection_id, path: f.path, size_bytes: f.size_bytes, created_at: now })))] : [];
}

/**
 * Deletes photos for good: every row about them, in one batch, and a note of
 * each file to delete. The files go next; a photo is never left half there.
 * Only photos in the trash since before `before` are taken, whatever the
 * caller read earlier. Answers the ids of the photos deleted.
 */
export async function erase(env: Env, ctx: TenantContext, s: IndexScope, assetIds: string[], requestId: string, before = Number.MAX_SAFE_INTEGER, now = Date.now(), opts: { /** Not after some days in the trash of the storage they are on. */ filesNow?: boolean; /** Not from the trash, and into none: a file that should not have been taken. */ unwanted?: boolean; /** Its own files are the caller's to take away. */ files?: "caller"; /** Whether it is in the trash or not, and then as from there. */ anywhere?: boolean } = {}): Promise<string[]> {
  if (assetIds.length === 0) return [];
  const claim = 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % CLAIMS);
  const mine = { trashed_at: claim, updated_at: now };
  await s.atomically([
    ...(opts.unwanted || opts.anywhere ? [s.updateStatement("photos_asset", { id: { in: assetIds }, trashed_at: null }, mine)] : []),
    s.updateStatement("photos_asset", { id: { in: assetIds }, trashed_at: { gt: CLAIMS, lt: before } }, mine),
    s.updateStatement("photos_asset", { id: { in: assetIds }, trashed_at: { lte: CLAIMS, not: claim }, updated_at: { lt: now - STALE_MS } }, mine),
  ]);
  const rows = await s.select<Slim>("photos_asset", { id: { in: assetIds }, trashed_at: claim }, { columns: ["id", "library_id", "owner_id", "taken_at"] });
  const all = await withClips(s, rows);
  if (all.length === 0) return [];
  const ids = { in: all.map((r) => r.id) };
  const made = { in: (await s.select<{ id: string }>("photos_derivative", { asset_id: ids }, { columns: ["id"] })).map((d) => d.id) };
  // People who saw it only in an album hear that the album has it no more.
  const placed = await s.select<{ album_id: string; asset_id: string }>("photos_album_asset", { asset_id: ids }, { columns: ["album_id", "asset_id"] });
  // In the control shard, so not in the same batch: first, because a link must not outlive its photo.
  await controlScope(env, ctx).delete("photos_shared_link_asset", { asset_id: ids });
  await s.atomically([
    // The photo's own files go to the trash of the storage they are on; what was made from them goes at once.
    ...(opts.unwanted ? [] : [s.trashOriginals(ids.in, now, { due: opts.filesNow === true })]),
    noteMadeStatement(env, ctx, ids.in, now, { originals: opts.unwanted === true && opts.files !== "caller" }),
    s.deleteStatement("photos_replica", { derivative_id: made }),
    s.deleteStatement("photos_derivative", { id: made }),
    s.deleteStatement("photos_replica", { asset_id: ids }),
    s.deleteStatement("photos_shard", { asset_id: ids }),
    s.deleteStatement("photos_erasure", { asset_id: ids }),
    s.deleteStatement("photos_asset_lock", { asset_id: ids }),
    ...(await leaving(s, ids.in, now)),
    s.updateStatement("photos_asset_media", { motion_asset_id: ids }, { motion_asset_id: null }),
    s.deleteStatement("photos_picture_edit", { picture_id: ids }),
    ...(["photos_activity", "photos_album_asset", "photos_asset_tag", "photos_asset_place", "photos_asset_folder", "photos_asset_edit", "photos_picture_edit", "photos_tidy_keep", "photos_asset_encryption", "photos_asset_media", "photos_job", "photos_media_job", "photos_repair"] as const).map((t) => s.deleteStatement(t, { asset_id: ids })),
    ...aiResults(env, ctx).forgetStatements(ids.in),
    ...aiPeople(env, ctx).forgetStatements(all, now),
    s.deleteStatement("photos_asset", { id: ids }),
    ...recounts(s, all),
    ...assetChanges(s, all, now, "delete"),
    ...(placed.length ? [changes(s, "album_asset", placed.map((x) => albumAssetId(x.album_id, x.asset_id)), "delete", now), changes(s, "album", [...new Set(placed.map((x) => x.album_id))], "upsert", now)] : []),
  ]);
  await emit(env, ctx, "photos.asset.deleted", { kind: "photos_asset", id: rows[0]!.id }, { assetIds: ids.in }, requestId);
  return rows.map((r) => r.id);
}

/**
 * Deletes files that are due, a few at a time; returns how many are left due.
 * A file that a photo names is never deleted, however it came to be here, and
 * neither is one that was the person's before it was a photo (PXM-1).
 */
export async function deleteFiles(env: Env, ctx: TenantContext, s: IndexScope, most: number, requestId: string, now = Date.now(), tell?: { gone: number }): Promise<number> {
  const due = await s.select<{ id: string; connection_id: string; path: string; size_bytes: number; attempts: number; not_before: number }>("photos_file_delete", { not_before: { lte: now }, attempts: { lt: ATTEMPTS } }, { orderBy: [["not_before", "asc"]], limit: most });
  const hub = env.STORAGE_HUB_WORKER;
  if (!hub || due.length === 0) return 0;
  const done: string[] = [];
  const named = new Set((await s.select<{ connection_id: string; path: string }>("photos_replica", { connection_id: { in: [...new Set(due.map((f) => f.connection_id))] }, path: { in: due.map((f) => f.path) } }, { columns: ["connection_id", "path"] })).map((r) => `${r.connection_id} ${r.path}`));
  const queue = due.filter((f) => !named.has(`${f.connection_id} ${f.path}`));
  done.push(...due.filter((f) => named.has(`${f.connection_id} ${f.path}`)).map((f) => f.id));
  const work = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      // Taken by one runner only, or its bytes would be given back twice.
      if ((await s.update("photos_file_delete", { id: f.id, not_before: f.not_before }, { attempts: f.attempts + 1, not_before: now + RETRY_MS })) === 0) continue;
      try {
        // A name can be taken again. What a photo now counts on is not deleted for an older one.
        if ((await s.count("photos_replica", { connection_id: f.connection_id, path: f.path })) === 0 && !(await isAdopted(s, f.connection_id, f.path))) await deleteObject(hub, ctx.tenantId, f.connection_id, f.path, f.size_bytes, requestId);
        done.push(f.id);
      } catch (err) {
        const code = err instanceof StorageCallError ? err.code : "upstream_error";
        // The connection was removed: its files are the owner's to keep.
        if (code === "not_found") done.push(f.id);
        else await s.update("photos_file_delete", { id: f.id }, { error: code, not_before: now + RETRY_MS * Math.min(24, 2 ** f.attempts) });
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  if (done.length) await s.delete("photos_file_delete", { id: { in: done } });
  // Who wants to know what went does not ask for a count of the rest each time.
  if (tell) return void (tell.gone = done.length), 0;
  return due.length === most ? s.count("photos_file_delete", { not_before: { lte: now }, attempts: { lt: ATTEMPTS } }) : 0;
}

export async function handleTrashAct(request: Request, env: Env, wait: Wait, org: string, action: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const most = action === "delete" ? BATCH : 500;
  const b = await bodyOf(request);
  const assetIds = assetIdsOf(b.assetIds, most);
  const now = filesNow(b.deleteFilesNow);
  if (now === null) return badFilesNow(requestId);
  if (!assetIds?.length) return errorResponse("validation_failed", `assetIds: 1 to ${most} asset ids`, 400, requestId);
  const inTrash = action !== "trash";
  const rows = (await editableAssets<AssetRow>(env, o.ctx, o.viewer, assetIds)).filter((r) => (r.trashed_at !== null) === inTrash && (action !== "delete" || mayErase(o, r)));
  // Files that were the person's before they were photos stay on their storage (PXM-1), and they should know.
  const left = action === "delete" ? await leftOver(o.s, rows.map((r) => r.id)) : {};
  const { result: done, filesLocked } = action === "delete"
    ? await sayingLocked(o.s, rows, () => erase(env, o.ctx, o.s, rows.map((r) => r.id), requestId, undefined, undefined, { filesNow: now }))
    : { result: await move(o, rows, action === "trash") };
  if (action === "delete" && done.length) wait(Promise.all([askKeeper(env, o.ctx, requestId), deleteFiles(env, o.ctx, o.s, 100, requestId)]));
  return successResponse({ changed: done, refused: assetIds.filter((id) => !done.includes(id)), ...(filesLocked ? { filesLocked } : {}), ...left }, requestId);
}

/**
 * Whether files are to go at once: `deleteFilesNow`, for someone who deletes a
 * photo, or replaces its file, to be rid of what is in it. Null for anything but
 * yes and no: a wish like that is not to be overheard.
 */
export const filesNow = (v: unknown): boolean | null => (v === undefined || v === false ? false : v === true ? true : null);
export const badFilesNow = (requestId: string) => errorResponse("validation_failed", "deleteFilesNow: true or false", 400, requestId);

/** Runs `work`, which puts these photos' files in the trash, and says which of them their provider holds, whoever asks, and until when. */
export async function sayingLocked<T>(s: IndexScope, rows: Slim[], work: () => Promise<T>, now = Date.now()): Promise<{ result: T; filesLocked?: LockedFiles }> {
  const ids = (await withClips(s, rows)).map((r) => r.id);
  const locked = ids.length ? await s.select<{ id: string }>("photos_replica", { asset_id: { in: ids }, locked_until: { gt: now } }, { columns: ["id"] }) : [];
  const result = await work();
  if (locked.length === 0) return { result };
  const kept = await s.select<{ locked_until: number }>("photos_trash_file", { id: { in: locked.map((r) => `bin_${r.id.slice(4)}`) } }, { columns: ["locked_until"] });
  return { result, ...(kept.length ? { filesLocked: { files: kept.length, until: iso(Math.max(...kept.map((k) => k.locked_until))) } } : {}) };
}

/** For work a person need not wait for; what does not finish is done by the cron. */
export type Wait = (work: Promise<unknown>) => void;

export async function handleTrash(request: Request, env: Env, org: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const after = readCursor(new URL(request.url).searchParams.get("cursor"));
  if (after === "bad") return badCursor(requestId);
  // Of a library they only look at, only their own. The moving
  // half of a live photo is not listed: it comes and goes with its still.
  const rows = await new AssetQuery(env, o.ctx).page<AssetRow>({ userId: actorId, libraryIds: [...o.viewer.libraries.keys()], trashed: editingOf(o.viewer), shown: true }, { order: "desc", limit: PAGE, after });
  return pageResponse(await assetViews(o.s, rows, o.viewer), cursorAfter(rows, PAGE), requestId);
}

export async function handleTrashAll(request: Request, env: Env, wait: Wait, org: string, action: string, actorId: string, requestId: string): Promise<Response> {
  const o = await open(env, org, actorId, requestId);
  if (o instanceof Response) return o;
  const now = filesNow((await bodyOf(request)).deleteFilesNow);
  if (now === null) return badFilesNow(requestId);
  const size = action === "empty" ? BATCH : 500;
  let locked: { filesLocked?: LockedFiles } = {};
  const all = [...o.viewer.libraries.keys()];
  const owned = all.filter((l) => o.viewer.libraries.get(l) === "owner");
  const which = action === "empty" ? { libraryIds: owned, trashed: owned } : { libraryIds: all, trashed: editingOf(o.viewer) };
  const rows = await new AssetQuery(env, o.ctx).page<AssetRow>({ userId: actorId, ...which, shown: true }, { order: "desc", limit: size });
  if (rows.length && action === "restore") await move(o, rows, false);
  const left = action === "empty" ? await leftOver(o.s, rows.map((r) => r.id)) : {};
  if (rows.length && action === "empty") {
    const { filesLocked } = await sayingLocked(o.s, rows, () => erase(env, o.ctx, o.s, rows.map((r) => r.id), requestId, undefined, undefined, { filesNow: now }));
    if (filesLocked) locked = { filesLocked };
    wait(Promise.all([askKeeper(env, o.ctx, requestId), deleteFiles(env, o.ctx, o.s, 100, requestId)]));
  }
  return successResponse({ changed: rows.length, more: rows.length === size, ...locked, ...left }, requestId);
}

/** Once a day: photos 30 days in the trash are deleted, and files that could not be are tried again. */
export async function sweepTrash(env: Env, now = Date.now()): Promise<{ photos: number; files: number }> {
  let photos = 0;
  let files = 0;
  for (const tenantId of await listTenantIds(env)) {
    const ctx = await contextForTenant(env, tenantId, "cron:trash");
    if (!ctx) continue;
    const s = indexScope(env, ctx);
    const requestId = `trash_${tenantId}_${now}`;
    const already = photos;
    // A bounded piece a day; what is left waits for tomorrow.
    const before = now - TRASH_DAYS * 86_400_000;
    for (let i = 0; i < 10; i++) {
      const old = await s.select<{ id: string }>("photos_asset", { trashed_at: { lt: before } }, { columns: ["id"], orderBy: [["trashed_at", "asc"]], limit: BATCH });
      photos += (await erase(env, ctx, s, old.map((r) => r.id), requestId, before)).length;
      if (old.length < BATCH) break;
    }
    if (photos > already) await askKeeper(env, ctx, requestId);
    files += await deleteFiles(env, ctx, s, 200, requestId, now);
  }
  return { photos, files };
}

/** How many files of these photos are the person's own and stay where they are (PXM-1); said only where there are any. */
async function leftOver(s: IndexScope, assetIds: string[]): Promise<{ filesLeft?: number }> {
  const n = await filesLeft(s, assetIds);
  return n ? { filesLeft: n } : {};
}
