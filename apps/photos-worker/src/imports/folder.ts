import { typeOf } from "@saas/media";
import { adoptStatement, controlScope, fileIndex, newId, type IndexedFile } from "@saas/photos-db";
import { orgRole } from "../access.js";
import { folderPath } from "../folders.js";
import { OURS_RE } from "../storage-names.js";
import { digestObject, lookAtFiles, StorageCallError, type Digest } from "../storage-client.js";
import { recordAsset, sameFile, type About } from "../store-asset.js";
import { notNow, sealed, settle, TRIES } from "./items.js";
import type { ItemRow, Job, Source } from "./job.js";

// Photos in a folder on a connection, taken in where they are (import design
// §1; PXM-1). The file becomes the photo's first copy, and stays the person's:
// it is read, and never moved, renamed, written to or deleted
// (`photos_adopted_file`). Policies then make the copies they want beside it.
//
// The file index says what there is. Every file is read to its end before it is
// a photo: its hashes are how a duplicate is known, and how a copy is proven later.

export interface FolderSource {
  connectionId: string;
  /** With its last slash; "" for everything. */
  folder: string;
}

const FILES = 500;
/** Files taken in one step, and bytes read in it. */
const ITEMS = 40;
const BYTES = 1024 ** 3;
const AT_ONCE = 4;
const LOOK_AGAIN_MS = 15_000;

export const sourceOf = (j: Job): FolderSource => JSON.parse(j.row.source) as FolderSource;

const row = (f: IndexedFile) => ({ ref: f.ref, name: f.name.slice(0, 1000), size_bytes: f.sizeBytes, state: "pending", detail: JSON.stringify({ at: f.modifiedAt, ...(f.checksumKind === "sha1" && f.checksum ? { sha1: f.checksum.toLowerCase() } : {}) }) });

interface Detail {
  at: number | null;
  sha1?: string;
  /** How far a very large file has been read. */
  more?: Record<string, unknown>;
}

export const folder: Source = {
  async allowed({ o, row: r }) {
    const role = await orgRole(o.env.MEMBERSHIP_WORKER, { id: r.user_id, type: r.user_id.startsWith("usr_") ? "user" : "service_principal" }, o.ctx.orgId, o.requestId);
    if (role === "unknown") return "unknown";
    // The names in someone's cloud are for those who may browse it.
    if (role !== "owner" && role !== "admin") return "not_a_manager";
    const { connectionId } = JSON.parse(r.source) as FolderSource;
    const c = await controlScope(o.env, o.ctx).first<{ state: string }>("storage_connection", { id: connectionId }, { columns: ["state"] });
    if (!c || c.state === "removed") return "connection_removed";
    return c.state === "paused" ? "connection_paused" : null;
  },

  async find(j) {
    const { o, row: r, cursor } = j;
    const { connectionId, folder: under } = sourceOf(j);
    const hub = o.env.STORAGE_HUB_WORKER!;
    if (!cursor.looked) {
      const look = await lookAtFiles(hub, o.ctx.tenantId, connectionId, r.created_at, cursor.asked !== true, o.requestId);
      cursor.asked = true;
      if (!look.ready) return { next: "wait", ms: LOOK_AGAIN_MS, ...(look.error ? { problem: "storage_unavailable" as const } : { progress: true }) };
      cursor.looked = true;
    }
    const files = await fileIndex(o.env, o.ctx, connectionId).under(under, (cursor.after as { name: string; ref: string } | undefined) ?? null, FILES);
    const theirs = files.filter((f) => !OURS_RE.test(f.name));
    const photos = theirs.filter((f) => typeOf("", f.name) !== null);
    if (photos.length) await o.s.atomically([o.s.insertManyStatement("photos_import_item", photos.map((f) => ({ import_id: r.id, ...row(f), updated_at: Date.now() })), { skip: true })]);
    cursor.other = (cursor.other ?? 0) + theirs.length - photos.length;
    const last = files.at(-1);
    if (last) cursor.after = { name: last.name, ref: last.ref };
    return files.length === FILES ? { next: "more" } : { next: "done" };
  },

  async take(j) {
    const { o, row: r } = j;
    const items = await o.s.select<ItemRow>("photos_import_item", { import_id: r.id, state: "pending" }, { orderBy: [["ref", "asc"]], limit: ITEMS });
    if (items.length === 0) return { next: "done" };
    const queue: ItemRow[] = [];
    for (let bytes = 0; items.length && (queue.length === 0 || bytes + items[0]!.size_bytes <= BYTES); bytes += queue.at(-1)!.size_bytes) queue.push(items.shift()!);
    const later: ItemRow[] = [];
    let took = 0;
    const work = async (): Promise<void> => {
      // The storage does not answer: the rest would only wait for the same.
      for (let i = queue.shift(); i && later.length === 0; i = queue.shift()) (await one(j, i)) ? took++ : later.push(i);
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    if (later.length === 0) return { next: "more" };
    // While all of it is out of reach no file is to blame; otherwise each has a few tries.
    const { breaker } = (await controlScope(o.env, o.ctx).first<{ breaker: string }>("storage_connection", { id: sourceOf(j).connectionId }, { columns: ["breaker"] })) ?? { breaker: "open" };
    if (breaker !== "open") for (const i of later) await notNow(j, i, "storage_unavailable");
    return { next: "wait", ms: 0, problem: "storage_unavailable", progress: took > 0 };
  },
};

/** Takes one file in. False when its storage does not answer now. */
async function one(j: Job, item: ItemRow): Promise<boolean> {
  const { o, row: r } = j;
  const { s, ctx, env } = o;
  const { connectionId } = sourceOf(j);
  const detail = JSON.parse(item.detail ?? "{}") as Detail;
  const end = (...how: Parameters<typeof settle> extends [Job, ItemRow, ...infer R] ? R : never) => settle(j, item, ...how).then(() => true);
  if (item.size_bytes === 0) return end("skipped", "empty");
  // A photo already, in this library or in someone else's.
  const [named] = await s.select<{ asset_id: string | null }>("photos_replica", { connection_id: connectionId, path: item.ref }, { columns: ["asset_id"], limit: 1 });
  if (named) {
    const here = named.asset_id && (await s.first<{ id: string; trashed_at: number | null; visibility: string; owner_id: string }>("photos_asset", { id: named.asset_id, library_id: r.library_id }, { columns: ["id", "trashed_at", "visibility", "owner_id"] }));
    if (!here || (here.visibility === "locked" && here.owner_id !== r.user_id)) return end("skipped", "in_use");
    return here.trashed_at === null ? end("duplicate", "in_library", here.id) : end("skipped", "in_trash", here.id);
  }
  const known = async (sha1: string): Promise<boolean> => {
    const same = await sameFile(s, r.library_id, sha1, r.user_id);
    if (!same) return false;
    if (same === "hidden") return end("skipped", "not_added");
    return same.asset.trashedAt ? end("skipped", "in_trash", same.asset.id) : end("duplicate", "in_library", same.asset.id);
  };
  // Some storage tells the hash: a file that is here already need not be read.
  if (detail.sha1 && (await known(detail.sha1))) return true;

  let read: Digest;
  try {
    read = await digestObject(env.STORAGE_HUB_WORKER!, ctx.tenantId, connectionId, item.ref, detail.more ?? null, o.requestId);
  } catch (err) {
    if (!(err instanceof StorageCallError)) throw err;
    if (err.code === "not_found") return end("skipped", "source_gone");
    if (err.code === "scope_insufficient") return end("failed", "scope_insufficient");
    if (err.code === "source_changed") {
      // Read again from its start; one that keeps changing is left out.
      if (item.attempts + 1 >= TRIES) return end("skipped", "source_changed");
      await s.update("photos_import_item", { import_id: r.id, ref: item.ref, state: "pending" }, { attempts: item.attempts + 1, detail: JSON.stringify({ at: detail.at }) });
      return true;
    }
    return false;
  }
  if ("more" in read) {
    await s.update("photos_import_item", { import_id: r.id, ref: item.ref, state: "pending" }, { detail: JSON.stringify({ ...detail, more: read.more }) });
    return true;
  }
  if (await known(read.sha1)) return true;

  const { file, sha1, sha256 } = read;
  const parts = item.name.split("/");
  const name = parts.pop()!;
  const mime = typeOf("", name)!;
  const about: About = { mime, name: name.slice(0, 200), takenAt: file.modifiedAt ?? detail.at ?? r.created_at, folder: folderPath(encodeURIComponent(parts.join("/"))), favourite: false, deviceId: null, deviceAssetId: null };
  const id = newId("ast");
  const now = Date.now();
  const made = await recordAsset(
    env, ctx, s,
    {
      id, libraryId: r.library_id, ownerId: r.user_id, about, sha1, sha256, sizeBytes: file.sizeBytes, wanted: 1, clip: null, quiet: true,
      copies: [{ connectionId, path: file.path, providerChecksum: file.providerChecksum, checksumKind: file.checksumKind, sizeBytes: file.sizeBytes }],
      also: [
        // Before anything can take it for a file of ours.
        adoptStatement(s, { connectionId, path: file.path, assetId: id, importId: r.id }, now),
        s.updateStatement("photos_import_item", { import_id: r.id, ref: item.ref }, { state: "added", reason: null, asset_id: id, detail: null, updated_at: now }),
      ],
    },
    o.requestId,
  );
  // The same file twice, side by side; or the photo is written and only the answer was lost.
  if (made === "hidden") return end("skipped", "not_added");
  // Its file is the person's and stays, whatever became of the photo.
  if (typeof made === "string") return sealed(j, item, id);
  return made.asset.id === id ? true : end("duplicate", "in_library", made.asset.id);
}

