import type { ImportItemReason, ImportProblem } from "@saas/contracts/photos-imports";
import { isVideoType, rangedSource, readMetadata, readMetadataOf, typeOf, type MediaMetadata } from "@saas/media";
import { controlScope, newId } from "@saas/photos-db";
import type { AssetRow } from "../assets.js";
import { folderPath } from "../folders.js";
import { originalKey } from "../original-key.js";
import { kindOf, recordAsset, sha, type About } from "../store-asset.js";
import { StorageCallError, storeOriginal, uploadContent } from "../storage-client.js";
import { fileDeletes } from "../trash.js";
import { filenameOf } from "../upload.js";
import { bring as inStep, complete, startUpload, type Now, type UploadRow } from "../uploads.js";
import { known, notNow, sealed, settle } from "./items.js";
import { Halt, SourceError, type ItemRow, type Job, type Outcome } from "./job.js";
import { differing, possible, type Said } from "./words.js";

// Copying a file from where it is into a library (PXM-3), for every source that
// is not a folder of the person's own. A small file is held in memory, proven,
// and written; a large one goes through an upload, a piece at a time, so that
// it can be cut off anywhere and go on (large-uploads design §1). Either way the
// photo's row and the item's are written together, or neither is.

/** What an item's `detail` holds. */
export interface Detail extends Said {
  /** The source's own hash of the file, in hex: a file that is here already is not fetched. */
  sha1?: string;
  mime?: string;
  favourite?: boolean;
  archived?: boolean;
  locked?: boolean;
  /** Its name, where the item's is not the whole of it. */
  filename?: string;
  /** When it was taken as far as anyone can tell, for a file that does not say. */
  guess?: number;
  folder?: string;
  /** The source's own id for it, kept with the photo: for a source whose bytes are not the same each time. */
  device?: { id: string; asset: string };
  /** What the source calls its moving half, for a live photo. */
  clip?: string;
  /** The id its photo will have, chosen before its file is written: cut off, it writes over that file and leaves no second one. */
  asset?: string;
}

/** The file at its source. */
export interface Remote {
  /** Its bytes from `offset`; all of the rest without a length. */
  open(offset: number, length?: number): Promise<Response>;
  /** Each opening reads it from its start, so all that is missing is asked for at once. */
  whole?: boolean;
}

export type Did =
  | "done"
  /** Some of it is here; the rest can come now. */
  | "more"
  /** Someone else is at work on it. */
  | "wait"
  | { later: ImportItemReason };

const MB = 1024 * 1024;
/** Files up to this are held whole, and so much at once: sent on, a file is there twice, and a Worker has 128 MB for everything. A test makes it less. */
export const LIMITS = { small: 16 * MB };
const HELD = 32 * MB;
const AT_ONCE = 4;
/** Files taken in one step, and bytes of a large one sent in it. */
const ITEMS = 24;
const STREAM = 600 * MB;
const CHECKING_MS = 15_000;

/** What the storage's refusal means for the item; throws when it means the same for every other. */
async function refused(j: Job, code: string): Promise<Did> {
  const wait = (problem: ImportProblem) => new Halt({ next: "wait", ms: 0, problem });
  if (code === "encryption_required") throw new Halt({ next: "stop", problem: code });
  if (code === "quota_exceeded") throw wait("storage_full");
  // Nowhere could it be put: there is nothing to write to, all of it is out of reach, or it has no room.
  if (code === "no_connections" || code === "under_replicated") throw wait(!(await writes(j, true)) ? "no_writable_storage" : (await writes(j)) ? "storage_full" : "storage_unavailable");
  return { later: code === "large_upload_unsupported" ? "too_large" : "storage_unavailable" };
}

/** A body whole; null when it is more than it may be. `said`: how long it is, where that is known. */
async function held(res: Response, most: number, said = NaN): Promise<Uint8Array | null> {
  const room = said <= most ? new Uint8Array(said) : null;
  const out: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const c of (res.body ?? new Blob([]).stream()) as unknown as AsyncIterable<Uint8Array>) {
      if (size + c.byteLength > (room ? said : most)) return null;
      if (room) room.set(c, size);
      else out.push(c);
      size += c.byteLength;
    }
  } catch {
    throw new SourceError("unavailable");
  }
  if (room) return room.subarray(0, size);
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of out) (all.set(c, at), (at += c.byteLength));
  return all;
}

const update = (j: Job, item: ItemRow, patch: Record<string, string | number | null>) => j.o.s.update("photos_import_item", { import_id: j.row.id, ref: item.ref, state: "pending" }, { ...patch, updated_at: Date.now() });

function aboutOf(j: Job, item: ItemRow, d: Detail, mime: string, meta: MediaMetadata | null): About {
  return {
    mime,
    name: filenameOf(new Headers({ "x-pixelroll-filename": encodeURIComponent(d.filename ?? item.name) })),
    takenAt: d.takenAt !== undefined && possible(d.takenAt) ? d.takenAt : (meta?.takenAt ?? d.guess ?? j.row.created_at),
    folder: folderPath(d.folder ? encodeURIComponent(d.folder) : null),
    favourite: d.favourite === true, deviceId: d.device?.id ?? null, deviceAssetId: d.device?.asset ?? null,
    ...(d.locked ? { visibility: "locked" as const } : d.archived ? { visibility: "archive" as const } : {}),
    edits: differing(d, meta),
  };
}

const turns = new WeakMap<Job, Map<string, Promise<unknown>>>();
/**
 * One after the other for the same file under two names, in the order they
 * wait in. Side by side both would be written; cut off then, nobody would know
 * of the second one's file.
 */
function inTurn<T>(j: Job, sha1: string, f: () => Promise<T>): Promise<T> {
  let of = turns.get(j);
  if (!of) turns.set(j, (of = new Map()));
  const mine = (of.get(sha1) ?? Promise.resolve()).then(f, f);
  of.set(sha1, mine);
  return mine;
}

/** Copies one file in. `clip` finds the moving half of a live photo, and brings that first. */
export async function bring(j: Job, item: ItemRow, remote: Remote, clip: () => Promise<AssetRow | null | Did> = async () => null): Promise<Did> {
  const d = JSON.parse(item.detail ?? "{}") as Detail;
  if (item.upload_id) return goOn(j, item, remote);
  return d.sha1 ? inTurn(j, d.sha1, () => fetched(j, item, d, remote, clip)) : fetched(j, item, d, remote, clip);
}

async function fetched(j: Job, item: ItemRow, d: Detail, remote: Remote, clip: () => Promise<AssetRow | null | Did>): Promise<Did> {
  if (d.sha1 && (await known(j, item, d.sha1, d.favourite))) return "done";
  const mime = typeOf(d.mime ?? "", item.name);
  if (!mime) return settle(j, item, "skipped", "unsupported_type").then(() => "done");
  if (item.size_bytes > LIMITS.small) return large(j, item, d, mime, remote, clip);
  const res = await remote.open(0);
  const size = Number(res.headers.get("content-length") ?? NaN);
  if (size > LIMITS.small) {
    // The source had not said how large it is.
    await res.body?.cancel().catch(() => undefined);
    await update(j, item, { size_bytes: size });
    return large(j, { ...item, size_bytes: size }, d, mime, remote, clip);
  }
  const bytes = await held(res, LIMITS.small, size);
  if (!bytes || (Number.isFinite(size) && bytes.byteLength !== size)) return { later: "source_unavailable" };
  return small(j, item, d, mime, bytes, clip);
}

async function small(j: Job, item: ItemRow, d: Detail, mime: string, bytes: Uint8Array, clip: () => Promise<AssetRow | null | Did>): Promise<Did> {
  if (bytes.byteLength === 0) return settle(j, item, "skipped", "empty").then(() => "done");
  const [sha1, sha256] = await Promise.all([sha("SHA-1", bytes), sha("SHA-256", bytes)]);
  if (d.sha1 && d.sha1 !== sha1) return { later: "source_changed" };
  const go = () => written(j, item, d, mime, bytes, { sha1, sha256 }, clip);
  return d.sha1 ? go() : inTurn(j, sha1, async () => ((await known(j, item, sha1, d.favourite)) ? "done" : go()));
}

async function written(j: Job, item: ItemRow, d: Detail, mime: string, bytes: Uint8Array, { sha1, sha256 }: { sha1: string; sha256: string }, clip: () => Promise<AssetRow | null | Did>): Promise<Did> {
  const { o, row: r } = j;
  const { env, ctx, s, requestId } = o;
  const meta = await readMetadataOf(bytes, mime).catch(() => null);
  // A motion photo has its video inside: what the source took out of it is not a second one.
  const half = isVideoType(mime) || meta?.motion ? null : await clip();
  if (typeof half === "string" || (half && "later" in half)) return half;

  const id = d.asset ?? newId("ast");
  if (!d.asset && (await update(j, item, { detail: JSON.stringify({ ...d, asset: id }) })) === 0) return "done";
  const about = aboutOf(j, item, d, mime, meta);
  let stored;
  try {
    stored = await storeOriginal(env.STORAGE_HUB_WORKER!, ctx.tenantId, id, originalKey(id, about.takenAt, mime), bytes, mime, { libraryId: r.library_id, kind: kindOf(mime), mime, ownerId: r.user_id, takenAt: about.takenAt, favourite: about.favourite }, requestId, "background");
  } catch (err) {
    if (err instanceof StorageCallError) return refused(j, err.code);
    throw err;
  }
  if (stored.copies.length === 0) return { later: "storage_unavailable" };
  const made = await recordAsset(env, ctx, s, {
    id, libraryId: r.library_id, ownerId: r.user_id, about, sha1, sha256, sizeBytes: bytes.byteLength, copies: stored.copies, wanted: stored.wanted, reasons: stored.reasons, ...(stored.lock ? { lock: stored.lock } : {}), ...(stored.shards ? { shards: stored.shards } : {}), clip: half, quiet: true,
    also: [s.updateStatement("photos_import_item", { import_id: r.id, ref: item.ref }, { state: "added", reason: null, asset_id: id, detail: null, size_bytes: bytes.byteLength, updated_at: Date.now() })],
  }, requestId);
  if (typeof made !== "string" && made.asset.id === id) return "done";
  // The same file came in another way at this moment, and that one is kept; or the library became encrypted.
  await s.atomically(fileDeletes(s, stored.copies.map((c) => ({ connection_id: c.connectionId, path: c.path, size_bytes: c.sizeBytes })), Date.now()));
  if (made === "sealed" || made === "unsealed") return sealed(j, item, id);
  await (made === "hidden" ? settle(j, item, "skipped", "not_added") : settle(j, item, "duplicate", "in_library", made.asset.id));
  return "done";
}

async function large(j: Job, item: ItemRow, d: Detail, mime: string, remote: Remote, clip: () => Promise<AssetRow | null | Did>): Promise<Did> {
  const { o, row: r } = j;
  const size = item.size_bytes;
  const src = rangedSource(size, async (offset, length) => (await held(await remote.open(offset, length), length)) ?? new Uint8Array());
  let meta: MediaMetadata | null;
  try {
    meta = await readMetadata(src, mime);
  } catch (err) {
    if (err instanceof SourceError) throw err;
    meta = null;
  }
  const half = isVideoType(mime) || meta?.motion ? null : await clip();
  if (typeof half === "string" || (half && "later" in half)) return half;
  const about = { ...aboutOf(j, item, d, mime, meta), liveVideoId: half?.id ?? null };
  if (!d.sha1) {
    // Started before, and cut off before that was written down. One with a hash is found by that.
    const open = await controlScope(o.env, o.ctx).select<UploadRow>("photos_upload", { user_id: r.user_id, library_id: r.library_id, size_bytes: size, checksum_sha1: null, state: "open", created_at: { gt: r.created_at } }, { limit: 50 });
    const mine = open.find((u) => u.about === JSON.stringify(about));
    if (mine) return under(j, item, mine.id, remote);
  }
  const started = await startUpload(o.env, o, r.library_id, { about, sizeBytes: size, checksum: d.sha1 ?? null }, null, undefined, true);
  if (started instanceof Response) {
    const { error } = (await started.json()) as { error: { code: string } };
    if (error.code === "too_many_uploads") return "wait";
    if (error.code === "conflict") return settle(j, item, "skipped", "not_added").then(() => "done");
    return refused(j, error.code);
  }
  if (started.answer.duplicate) return (await known(j, item, d.sha1!, d.favourite)) ? "done" : "more";
  return under(j, item, started.answer.upload.id, remote);
}

/** Goes on with this upload. Written down before a byte is sent, so that whoever takes over knows where. */
async function under(j: Job, item: ItemRow, id: string, remote: Remote): Promise<Did> {
  if ((await update(j, item, { upload_id: id })) === 0) return "done";
  return goOn(j, { ...item, upload_id: id }, remote);
}

/** A large file that is under way: sends what is missing, or sees how it ended. */
async function goOn(j: Job, item: ItemRow, remote: Remote): Promise<Did> {
  const { o } = j;
  const { env, ctx, requestId } = o;
  const row = await controlScope(env, ctx).first<UploadRow>("photos_upload", { id: item.upload_id!, user_id: j.row.user_id });
  const again = async (reason: ImportItemReason): Promise<Did> => (await update(j, item, { upload_id: null }), { later: reason });
  if (!row) return again("internal_error");
  let now: Now = await inStep(env, o, row);
  if (now.row.state === "open") {
    // Its storage did not say how it stands.
    if (!now.at) return { later: "storage_unavailable" };
    let at = now.at.receivedBytes;
    const until = at + STREAM;
    while (at < row.size_bytes && at < until) {
      const res = await remote.open(at, remote.whole ? row.size_bytes - at : Math.min(now.at.sendBytes, row.size_bytes - at));
      const got = await uploadContent(env.STORAGE_HUB_WORKER!, ctx.tenantId, row.id, at, "skip", res.body, requestId);
      if (!got.ok) return refused(j, got.code);
      if (got.data.receivedBytes <= at) return { later: "source_unavailable" };
      at = got.data.receivedBytes;
    }
    if (at < row.size_bytes) return "more";
    const ended = await complete(env, o, row);
    if (ended instanceof Response) return { later: "storage_unavailable" };
    now = ended;
  }
  const { state, result_id, asset_id, error } = now.row;
  if (state === "open" || state === "checking") return "wait";
  if (state === "done") {
    await (result_id === asset_id ? settle(j, item, "added", null, result_id) : settle(j, item, "duplicate", "in_library", result_id));
    return "done";
  }
  const { code } = (error ? JSON.parse(error) : {}) as { code?: string };
  if (code === "conflict") return settle(j, item, "skipped", "not_added").then(() => "done");
  if (code === "encryption_required") {
    await again("not_added");
    throw new Halt({ next: "stop", problem: code });
  }
  return again(code === "checksum_mismatch" ? "source_changed" : "storage_unavailable");
}

/** Takes some of the items that wait, several at a time, and no more bytes in memory than a Worker has. */
export async function takeSome(j: Job, one: (item: ItemRow) => Promise<Did>, answers: () => Promise<ImportProblem | null>): Promise<Outcome> {
  const { o, row: r } = j;
  const items = await o.s.select<ItemRow>("photos_import_item", { import_id: r.id, state: "pending" }, { orderBy: [["ref", "asc"]], limit: ITEMS });
  if (items.length === 0) return { next: "done" };
  const later: { item: ItemRow; reason: ImportItemReason }[] = [];
  let [did, more, streamed] = [0, 0, 0];
  let stop: Outcome | null = null;
  const weight = (i: ItemRow) => (i.size_bytes > LIMITS.small ? HELD : i.size_bytes || LIMITS.small);
  while (items.length && !stop && !later.length && !streamed) {
    const group: ItemRow[] = [];
    for (let bytes = 0; items.length && group.length < AT_ONCE && (group.length === 0 || bytes + weight(items[0]!) <= HELD); bytes += weight(group.at(-1)!)) group.push(items.shift()!);
    await Promise.all(
      group.map(async (item) => {
        try {
          const out = await one(item);
          if (out === "done") did++;
          else if (out === "more") (more++, streamed++);
          else if (typeof out === "object") later.push({ item, reason: out.later });
        } catch (err) {
          if (err instanceof Halt) stop = err.outcome;
          else if (!(err instanceof SourceError)) throw err;
          else if (err.code === "refused" && (await answers()) === "source_refused") stop = { next: "stop", problem: "source_refused" };
          // Taken away over there since it was found, or not for this key.
          else if (err.code === "not_found" || err.code === "refused") await settle(j, item, "skipped", "source_gone");
          else later.push({ item, reason: "source_unavailable" });
        }
      }),
    );
  }
  const progress = did + more > 0;
  if (stop) return (stop as Outcome).next === "wait" ? { ...(stop as Extract<Outcome, { next: "wait" }>), progress } : stop;
  if (later.length === 0) return progress ? { next: "more" } : { next: "wait", ms: CHECKING_MS, progress: true };
  // While all of it is out of reach no file is to blame; otherwise each has a few tries.
  const source = later.some((l) => l.reason === "source_unavailable") ? await answers() : null;
  if (source === "source_refused") return { next: "stop", problem: source };
  const down = later.some((l) => l.reason === "storage_unavailable") && !(await writes(j));
  for (const { item, reason } of later) {
    if (reason === "too_large") await settle(j, item, "failed", reason);
    else if (!(reason === "source_unavailable" && source) && !(reason === "storage_unavailable" && down)) await notNow(j, item, reason);
  }
  return { next: "wait", ms: 0, progress, ...(source ? { problem: source } : down ? { problem: "storage_unavailable" as const } : {}) };
}

/** Is there storage that takes files now; or, with `ever`, once it is in reach again? */
async function writes(j: Job, ever = false): Promise<boolean> {
  const { env, ctx } = j.o;
  return (await controlScope(env, ctx).count("storage_connection", { state: "active", mode: { in: ["rw", "append"] }, ...(ever ? {} : { breaker: { not: "open" } }) })) > 0;
}
