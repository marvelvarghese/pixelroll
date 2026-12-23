import { controlScope, fileIndex, indexScope, isAdopted, trashByConnection, type TenantContext } from "@saas/photos-db";
import { AdapterError, type StorageAdapter, type StoredObject } from "@saas/storage-adapters";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { connectionAdapter } from "./objects.js";
import type { Layout } from "./placement.js";
import { giveBack } from "./space.js";

// The trash on each service (placement design §1; PXP-10). When a photo is
// deleted for good, or a damaged copy was replaced, its file is moved to
// `.photos/trash/` on the connection it is on, and deleted there once that
// connection's days have passed. PixelRoll does not know the photo any more: a
// person can take the file out by hand, and that is what the days are for.
//
// The files are noted in `photos_trash_file` by whoever forgets the photo. Here,
// in the keeper's alarm, each is taken a step further. Every step looks at the
// provider first and can be done twice.
//
// Copies PixelRoll moves elsewhere (removal.ts) do not come here: the photo is
// still there, checked, on the connections that keep it.

export const TRASH_FOLDER = ".photos/trash";
export const TRASH_DAYS = 7;
export const MAX_TRASH_DAYS = 90;
const EXT_RE = /\.[a-z0-9]{1,8}$/i;
const PAGE = 24;
const AT_ONCE = 4;
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

interface Row {
  id: string;
  connection_id: string;
  path: string;
  name: string;
  size_bytes: number;
  provider_checksum: string | null;
  state: "waiting" | "kept";
  deleted_at: number;
  locked_until: number | null;
  attempts: number;
}

/** How many days each connection keeps such files. */
async function daysOf(env: Env, ctx: TenantContext): Promise<(connectionId: string) => number> {
  const set = new Map((await controlScope(env, ctx).select<{ connection_id: string; trash_days: number }>("storage_connection_setting")).map((r) => [r.connection_id, r.trash_days]));
  return (id) => set.get(id) ?? TRASH_DAYS;
}

/** `IMG 1.jpg` → `.photos/trash/IMG 1-7F3K9QXT.jpg`: what people called it, and never another file's name. */
export function trashKey(name: string, id: string): string {
  const base = (name.split(/[\\/]/).at(-1) ?? "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._ ()-]+/gu, "_");
  const ext = EXT_RE.exec(base)?.[0] ?? "";
  const stem = [...base.slice(0, base.length - ext.length)].slice(0, 60).join("").replace(/^[. ]+|[. ]+$/g, "") || "file";
  return `${TRASH_FOLDER}/${stem}-${id.slice(-8)}${ext}`;
}

/** Is this the file we mean? One that was changed since is not ours to touch. */
const ours = (row: Row, there: StoredObject): boolean => row.provider_checksum === null || there.providerChecksum === null || (there.providerChecksum === row.provider_checksum && there.sizeBytes === row.size_bytes);

/** Takes one file a step further. */
async function one(env: Env, ctx: TenantContext, row: Row, days: number, now: number): Promise<void> {
  const s = indexScope(env, ctx);
  const drop = async (freed: boolean): Promise<void> => {
    // The bytes are given back after the row went, and once: a stop in between leaves them counted, which the next recount puts right.
    if ((await s.delete("photos_trash_file", { id: row.id })) > 0 && freed) await giveBack(env, ctx, row.connection_id, row.size_bytes);
  };
  // A name can be taken again: what a photo now counts on is not deleted for an older one.
  const here = { connection_id: row.connection_id, path: row.path };
  if ((await s.count("photos_replica", here)) + (await s.count("photos_shard", here)) > 0) return drop(true);
  // Never the person's own file. None is noted here; this is for a mistake elsewhere.
  if (await isAdopted(s, row.connection_id, row.path)) return drop(false);
  let adapter: StorageAdapter;
  let usable: boolean;
  try {
    const c = await connectionAdapter(env, ctx, row.connection_id, `trash_${row.id}`, { priority: 9 });
    [adapter, usable] = [c.adapter, c.row.mode === "rw" && c.row.state !== "paused"];
  } catch (err) {
    // The connection was removed: its files are its owner's.
    if (err instanceof CustodyError && err.code === "not_found") return drop(false);
    throw err;
  }
  // Left alone while its owner has paused it, or lets nothing be deleted there.
  if (!usable) throw new AdapterError("trash", 409, "nothing is to be deleted there now", { code: "unavailable" });
  const key = trashKey(row.name, row.id);
  let at = await adapter.head(row.path);
  // Moved before a stop, on a provider that knows files by their name.
  if (!at && row.state === "waiting") at = await adapter.find(key);
  if (!at) return drop(true);
  if (at.path === row.path && !ours(row, at)) return drop(true);

  if (row.deleted_at + days * DAY <= now && (row.locked_until ?? 0) <= now) {
    await adapter.delete(at.path);
    // Stopped between the two halves of a move, it is in both places.
    const twin = row.state === "waiting" ? await adapter.find(key) : null;
    if (twin) await adapter.delete(twin.path);
    await fileIndex(env, ctx, row.connection_id).forget([{ path: row.path }, { path: at.path }]);
    return drop(true);
  }
  if (row.state === "kept") return;
  if ((row.locked_until ?? 0) <= now && at.path === row.path) {
    try {
      // Null when it went meanwhile: another alarm may have moved it a moment ago.
      const moved = (await adapter.move(row.path, key)) ?? (await adapter.find(key));
      if (!moved) return drop(true);
      at = moved;
    } catch (err) {
      // It cannot be moved there. It stays where it is until its days have passed.
      if (!(err instanceof AdapterError && err.code === "invalid")) throw err;
    }
  }
  await fileIndex(env, ctx, row.connection_id).forget([{ path: row.path }]);
  await s.update("photos_trash_file", { id: row.id, state: "waiting" }, { state: "kept", path: at.path, provider_checksum: at.providerChecksum, size_bytes: at.sizeBytes, attempts: 0, error: null, not_before: 0 });
}

/** Works through a page of what is due. True when there may be more. */
export async function trashStep(env: Env, ctx: TenantContext, layout: Layout): Promise<{ more: boolean; did: number }> {
  const s = indexScope(env, ctx);
  const now = Date.now();
  const days = await daysOf(env, ctx);
  const due = await s.select<Row>("photos_trash_file", { state: "waiting", not_before: { lte: now } }, { orderBy: [["not_before", "asc"]], limit: PAGE });
  for (const c of layout.conns) {
    if (due.length >= PAGE) break;
    due.push(...(await s.select<Row>("photos_trash_file", { connection_id: c.id, state: "kept", deleted_at: { lte: now - days(c.id) * DAY }, not_before: { lte: now } }, { orderBy: [["deleted_at", "asc"]], limit: PAGE - due.length })));
  }
  const queue = [...due];
  const silent = new Set<string>();
  const work = async (): Promise<void> => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      const wait = (error: string) => s.update("photos_trash_file", { id: row!.id }, { attempts: row!.attempts + 1, error, not_before: now + HOUR * Math.min(24, 2 ** Math.min(row!.attempts, 5)) });
      if ((row.locked_until ?? 0) > now && row.state === "kept") {
        await s.update("photos_trash_file", { id: row.id }, { not_before: row.locked_until });
        continue;
      }
      // One that does not answer is not asked about each of its files.
      if (silent.has(row.connection_id)) {
        await wait("unreachable");
        continue;
      }
      try {
        await one(env, ctx, row, days(row.connection_id), now);
      } catch (err) {
        const known = err instanceof CustodyError || err instanceof AdapterError;
        if (known && ["auth", "throttled", "unavailable", "connection_tripped"].includes(err.code)) silent.add(row.connection_id);
        await wait(known ? err.code : "unreachable");
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return { more: due.length >= PAGE, did: due.length };
}

/** When the next file is due, if any. */
export async function trashDueAt(env: Env, ctx: TenantContext, layout: Pick<Layout, "conns">): Promise<number | null> {
  const s = indexScope(env, ctx);
  const at: number[] = [];
  const [waiting] = await s.select<{ not_before: number }>("photos_trash_file", { state: "waiting" }, { columns: ["not_before"], orderBy: [["not_before", "asc"]], limit: 1 });
  if (waiting) at.push(waiting.not_before);
  const days = await daysOf(env, ctx);
  for (const c of layout.conns) {
    const [first] = await s.select<{ deleted_at: number; not_before: number }>("photos_trash_file", { connection_id: c.id, state: "kept" }, { columns: ["deleted_at", "not_before"], orderBy: [["deleted_at", "asc"]], limit: 1 });
    if (first) at.push(Math.max(first.not_before, first.deleted_at + days(c.id) * DAY));
  }
  return at.length ? Math.min(...at) : null;
}

export async function trashOn(env: Env, ctx: TenantContext, connectionId: string): Promise<{ days: number; files: number; bytes: number }> {
  const [days, all] = await Promise.all([daysOf(env, ctx), trashByConnection(env, ctx)]);
  return { days: days(connectionId), ...(all.get(connectionId) ?? { files: 0, bytes: 0 }) };
}

/** Everything in it is due now. */
export const emptyTrash = (env: Env, ctx: TenantContext, connectionId: string): Promise<number> => indexScope(env, ctx).update("photos_trash_file", { connection_id: connectionId }, { deleted_at: 0, not_before: 0 });
