import { indexScope, isAdopted, newId, fileIndex, trashStatements, type TenantContext } from "@saas/photos-db";
import type { StorageAdapter } from "@saas/storage-adapters";
import { CHECK_KEY } from "./connections.js";
import { checkCopy } from "./check.js";
import type { Env } from "./env.js";
import { connectionAdapter } from "./objects.js";
import { evaluate, placeKey, type CopyGroup, type Layout, type Spread } from "./placement.js";
import { shardsStand } from "./shards.js";
import { giveBack } from "./space.js";
import { COPY_COLUMNS, held, type CopyRow } from "./survey.js";

// Taking one of a photo's copies away. The rule everything here serves: never
// the last good copy.
//
//   1. Say so first: the row becomes `draining`, and is a copy no longer.
//   2. Read the photo's rows again. Whoever else is removing a copy has said so
//      too by now, and of two that begin at once, neither counts the other's.
//   3. Ask each provider that is to keep a copy, now. Every copy the photo
//      should have must be there and be right; if only one is left to rely on,
//      its bytes are read. One on a computer that has been away for too long is
//      neither asked nor relied on.
//   4. Say that this was found: the row becomes `trashed`. Until then its
//      connection still holds a copy, and cannot be taken away (manage.ts).
//   5. Delete the file, unless it is not the one we wrote.
//   6. Forget the row.
//
// A photo that is to be kept as shards is safe without a whole copy only when all
// of its shards are there and are what it was cut into (shards.ts): then the
// last whole copy goes too.
//
// The person's own file, adopted where it was, is not deleted either: once the
// others are found to be there the photo forgets it, and it stays theirs (PXM-1).
//
// A file its provider holds (Object Lock) is not deleted in step 5 but noted, to
// be deleted when it may.
//
// Stopped anywhere, it begins again at 1. If the others are not all there, the
// copy is asked about and gets its row back.
//
// Whatever a provider answers that is not a yes is a "not now" for this photo:
// one file that cannot be deleted must not keep the others waiting.

export type Removed =
  | { done: true }
  /** Not now: another copy is not where it should be, or a provider does not answer. */
  | { done: false; why: "copies_missing" | "unreachable" | "locked" };

/**
 * Whether two connections with a file at the same path hold one file: a bucket
 * can have a second name that nobody noticed, and then the "other copy" is the
 * one about to be deleted. A mark written through one is looked for through the
 * other, once for each pair of them. Null: they could not be asked.
 */
const oneFolder = new WeakMap<Layout, Map<string, boolean>>();
async function sameFolder(layout: Layout, a: string, b: string, open: (id: string) => Promise<StorageAdapter>): Promise<boolean | null> {
  const known = oneFolder.get(layout) ?? new Map<string, boolean>();
  oneFolder.set(layout, known);
  const pair = [a, b].sort().join(" ");
  if (known.has(pair)) return known.get(pair)!;
  for (const [write, read] of [[a, b], [b, a]] as const) {
    try {
      const [here, there] = [await open(write), await open(read)];
      const mark = `${CHECK_KEY}-${crypto.randomUUID()}`;
      const file = await here.put(mark, new TextEncoder().encode(`pixelroll ${new Date().toISOString()}`), "text/plain");
      const seen = await there.find(mark).finally(() => here.delete(file.path).catch(() => undefined));
      known.set(pair, seen !== null);
      return seen !== null;
    } catch {
      // One may take no files, being full or read-only: then the other way round.
    }
  }
  return null;
}

type By = { groups: CopyGroup[]; spread: Spread | null };

/** Whether these copies are all that a photo should have, asked of their providers now. If only one answers and is good, its bytes are read. */
async function standing(env: Env, ctx: TenantContext, layout: Layout, id: string, copies: CopyRow[], size: number, by: By, open: (connectionId: string) => Promise<StorageAdapter>, now: number): Promise<"ok" | "copies_missing" | "unreachable"> {
  const s = indexScope(env, ctx);
  const e = evaluate(id, size, held(copies), layout.conns, by.groups, by.spread, now);
  if (e.missing.length || copies.length === 0) return "copies_missing";
  const good: { r: CopyRow; read: boolean }[] = [];
  let silent = false;
  let changed = false;
  const check = async (r: CopyRow, read: boolean): Promise<void> => {
    try {
      const v = await checkCopy(env, ctx, await open(r.connection_id), r, { read });
      if (v.state === "ok") good.push({ r, read: read || v.read });
      else {
        changed = true;
        await s.update("photos_replica", { id: r.id, state: "ok", path: r.path }, { state: v.state === "missing" ? "missing" : "suspect" });
      }
    } catch {
      silent = true;
    }
  };
  for (const r of copies) await check(r, copies.length === 1);
  // The others did not answer, or are bad: the photo would rest on this one, as if it were the only one.
  const alone = good.length === 1 && good.length >= e.wanted && !good[0]!.read ? good.pop() : undefined;
  if (alone) await check(alone.r, true);
  if (good.length >= e.wanted) return "ok";
  return changed || !silent ? "copies_missing" : "unreachable";
}

/** Whether the provider of any of these copies says it is there as it was. */
async function anyGood(env: Env, ctx: TenantContext, copies: CopyRow[], open: (connectionId: string) => Promise<StorageAdapter>): Promise<boolean> {
  for (const r of copies) {
    const v = await open(r.connection_id).then((a) => checkCopy(env, ctx, a, r, { read: false })).catch(() => null);
    if (v?.state === "ok") return true;
  }
  return false;
}

/** Whether a photo is whole wherever its rule wants it, so that its shards can go (shards.ts). */
export async function wholeStand(env: Env, ctx: TenantContext, layout: Layout, assetId: string, size: number, by: By, requestId: string, now = Date.now()): Promise<boolean> {
  const at = new Map(layout.conns.map((c) => [c.id, c]));
  const rows = (await indexScope(env, ctx).select<CopyRow>("photos_replica", { asset_id: assetId, state: "ok" }, { columns: COPY_COLUMNS })).filter((r) => at.get(r.connection_id) && at.get(r.connection_id)!.state !== "draining" && !at.get(r.connection_id)!.away);
  return (await standing(env, ctx, layout, assetId, rows, size, by, async (id) => (await connectionAdapter(env, ctx, id, requestId, { priority: 8 })).adapter, now)) === "ok";
}

export async function removeCopy(env: Env, ctx: TenantContext, layout: Layout, row: CopyRow, size: number, by: By & { /** The photo is to be kept as shards; `alone`: with no whole copy. */ shards?: { alone: boolean } }, requestId: string, now = Date.now()): Promise<Removed> {
  const s = indexScope(env, ctx);
  const open = async (id: string) => (await connectionAdapter(env, ctx, id, requestId, { priority: 8 })).adapter;
  const at = new Map(layout.conns.map((c) => [c.id, c]));
  const locked = row.locked_until !== null && row.locked_until > now;
  // One that is good and merely not needed stays a copy for as long as it is locked.
  if (locked && row.state === "ok" && at.get(row.connection_id)?.state === "active") return { done: false, why: "locked" };
  if (row.state !== "draining" && (await s.update("photos_replica", { id: row.id, state: row.state, connection_id: row.connection_id, path: row.path }, { state: "draining" })) === 0) return { done: true };

  /** Its removal is off: it is what its provider says it is. */
  const keep = async (why: "copies_missing" | "unreachable"): Promise<Removed> => {
    // One found half way may have been deleted already: only its provider can say.
    let state: CopyRow["state"] = row.state;
    try {
      const v = await checkCopy(env, ctx, await open(row.connection_id), row, { read: false });
      state = v.state === "ok" ? "ok" : v.state === "missing" ? "missing" : "suspect";
    } catch {
      // Not known: it stays as it was.
    }
    if (state === "trashed") state = "draining";
    if (state !== "draining") await s.update("photos_replica", { id: row.id, state: "draining" }, { state });
    return { done: false, why };
  };

  const of = row.asset_id ? { asset_id: row.asset_id } : { derivative_id: row.derivative_id };
  const others = (await s.select<CopyRow>("photos_replica", { ...of, id: { not: row.id } }, { columns: COPY_COLUMNS })).filter((r) => r.state === "ok");
  const own = at.get(row.connection_id);
  // Its connection was removed: the files there are the owner's.
  if (!own) return void (await s.delete("photos_replica", { id: row.id, state: "draining" })), { done: true };
  // Another row for the very same file, through a second connection to the same
  // folder: the row goes and the file stays.
  const forget = [s.deleteStatement("photos_replica", { id: row.id, state: { in: ["draining", "trashed"] } }), s.insertStatement("photos_change", { id: newId("chg", now), entity: "replica", entity_id: row.id, op: "delete", at: now })];
  if (others.some((r) => r.path === row.path && at.get(r.connection_id) && placeKey(at.get(r.connection_id)!) === placeKey(own))) return void (await s.atomically(forget)), { done: true };
  const elsewhere = others.filter((r) => {
    const c = at.get(r.connection_id);
    return c && c.state !== "draining" && placeKey(c) !== placeKey(own);
  });
  // A copy on a computer that is away is not relied on, so it is no reason to read less of the others.
  const relied = elsewhere.filter((r) => !at.get(r.connection_id)!.away);
  if (by.shards && row.asset_id) {
    // Without another whole copy the photo will rest on them, so every byte is read. One whose
    // provider does not say it is there is none; where whole copies are wanted too, `standing` asks.
    const other = by.shards.alone ? await anyGood(env, ctx, relied, open) : relied.length > 0;
    const st = await shardsStand(env, ctx, layout, row.asset_id, row.sha256, { read: !other }, open);
    if (!st.complete) return keep(st.silent ? "unreachable" : "copies_missing");
  }
  if (!by.shards?.alone) {
    const stand = await standing(env, ctx, layout, row.asset_id ?? row.derivative_id!, relied, size, by, open, now);
    if (stand !== "ok") return keep(stand);
  }
  if (await isAdopted(s, row.connection_id, row.path)) return void (await s.atomically(forget)), { done: true };
  // Those that are away too: one of them may be this very folder.
  let unsure = false;
  for (const r of elsewhere.filter((x) => x.path === row.path)) {
    const same = await sameFolder(layout, row.connection_id, r.connection_id, open);
    if (same) return void (await s.atomically(forget)), { done: true };
    unsure ||= same === null;
  }

  // Its provider will not delete it yet. The photo does not need it, so it is
  // PixelRoll's to delete later, from where it is (trash.ts), and no copy any more.
  if (locked) return void (await s.atomically([...trashStatements(s, [{ connection_id: row.connection_id, path: row.path, size_bytes: row.size_bytes, provider_checksum: row.provider_checksum, locked_until: row.locked_until }], now), ...forget])), { done: true };
  if ((await s.update("photos_replica", { id: row.id, state: "draining" }, { state: "trashed" })) === 0) return { done: false, why: "copies_missing" };
  // Not deleted before that is known. The connection may go, with its files.
  if (unsure) return { done: false, why: "unreachable" };

  try {
    const { adapter, row: connection } = await connectionAdapter(env, ctx, row.connection_id, requestId, { priority: 8 });
    const there = connection.mode === "rw" ? await adapter.head(row.path) : null;
    // A file of the same name that is not what we wrote is somebody's; it stays.
    const ours = there && there.sizeBytes === row.size_bytes && (there.providerChecksum === null || row.provider_checksum === null || there.providerChecksum === row.provider_checksum);
    if (there && ours) {
      await adapter.delete(row.path);
      await giveBack(env, ctx, row.connection_id, row.size_bytes);
    }
    await fileIndex(env, ctx, row.connection_id).forget([{ path: row.path }]);
  } catch {
    // The row stays `trashed`: no copy any more, and no reason to keep the
    // connection. When it answers again, all of this is asked again first.
    return { done: false, why: "unreachable" };
  }
  await s.atomically(forget);
  return { done: true };
}
