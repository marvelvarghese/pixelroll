import { fileIndex, indexScope, newId, type IndexScope, type TenantContext } from "@saas/photos-db";
import { shardPiece, verifyCopy, wholePieces, type Coding, type Piece, type StorageAdapter } from "@saas/storage-adapters";
import type { Env } from "./env.js";
import { connectionAdapter } from "./objects.js";
import { placeKey, type HeldShard, type Layout } from "./placement.js";
import { giveBack } from "./space.js";

// Photos kept as shards (placement design §1; PXP-12). The format and the
// arithmetic are in @saas/storage-adapters (shards.ts), where shards belong is in
// @saas/placement, transfers make them (transfer-queue.ts) and the keeper decides
// (keeper.ts). Here: reading and proving them, and taking one away.
//
// A photo is uploaded whole. The keeper has it cut, one shard after another, and
// the whole copy goes only when every shard was read back from its provider and
// is what the photo's own file was cut into. Until then it stays, whatever
// happens to the shards.

export interface ShardRow {
  id: string;
  asset_id: string;
  shard_index: number;
  connection_id: string;
  path: string;
  provider_checksum: string | null;
  sha256: string;
  size_bytes: number;
  state: "ok" | "suspect" | "missing" | "draining" | "trashed";
}
export const SHARD_COLUMNS = ["id", "asset_id", "shard_index", "connection_id", "path", "provider_checksum", "sha256", "size_bytes", "state"];

export interface ErasureRow {
  asset_id: string;
  k: number;
  m: number;
  size_bytes: number;
  sha256: string;
  checksum_sha1: string;
  sums: string;
}
export const codingOf = (e: ErasureRow): Coding => ({ k: e.k, m: e.m, sizeBytes: e.size_bytes, sha256: e.sha256 });
export const sumsOf = (e: ErasureRow): string[] => JSON.parse(e.sums) as string[];
/** Its removal was begun; `trashed` when what stays was found where it should be, so that its connection may go. */
export const goingShard = (r: ShardRow): boolean => r.state === "draining" || r.state === "trashed";
export const heldShards = (rows: ShardRow[]): HeldShard[] => rows.flatMap((r) => (goingShard(r) ? [] : [{ id: r.id, index: r.shard_index, connectionId: r.connection_id, state: r.state === "ok" ? ("ok" as const) : ("bad" as const) }]));

type Open = (connectionId: string) => Promise<StorageAdapter>;

/** Everything a photo's bytes can be read from: its shards, and its whole copies seen as shards. Connections that cannot be opened are left out. */
export async function piecesOf(coding: Coding, shards: Pick<ShardRow, "id" | "connection_id" | "path" | "shard_index">[], whole: { id: string; connection_id: string; path: string }[], open: Open): Promise<Piece[]> {
  const opened = await Promise.all(
    [...whole.map((w) => async () => wholePieces(await open(w.connection_id), w.path, coding, w.id)), ...shards.map((h) => async () => [shardPiece(await open(h.connection_id), h.path, h.shard_index, h.id)])].map((f) => f().catch(() => [])),
  );
  return opened.flat();
}

/**
 * Asks each provider about a photo's shards, now. `complete`: every one of the
 * k+m is there, in a place of its own, and is what the photo was cut into; with
 * `read`, its bytes say so. What is found bad is written down, unless `note` is false.
 */
export async function shardsStand(env: Env, ctx: TenantContext, layout: Layout, assetId: string, sha256: string | null, opts: { read: boolean; note?: boolean }, open: Open): Promise<{ complete: boolean; silent: boolean }> {
  const s = indexScope(env, ctx);
  const e = await s.first<ErasureRow>("photos_erasure", { asset_id: assetId });
  // Cut from another file than the copy in question: then they are no reason for it to go.
  // A copy without a SHA-256 is of the photo's file, and so are shards that were cut from a file with the photo's SHA-1.
  const same = e && (sha256 === null ? (await s.count("photos_asset", { id: assetId, checksum_sha1: e.checksum_sha1 })) > 0 : e.sha256 === sha256);
  if (!same) return { complete: false, silent: false };
  const sums = sumsOf(e);
  const at = new Map(layout.conns.map((c) => [c.id, c]));
  const places = new Set<string>();
  const found = new Set<number>();
  let silent = false;
  for (const r of await s.select<ShardRow>("photos_shard", { asset_id: assetId, state: "ok" }, { columns: SHARD_COLUMNS, orderBy: [["shard_index", "asc"]] })) {
    const c = at.get(r.connection_id);
    if (!c || c.state === "draining" || found.has(r.shard_index) || places.has(placeKey(c)) || r.sha256 !== sums[r.shard_index]) continue;
    try {
      const v = await verifyCopy(await open(r.connection_id), { path: r.path, providerChecksum: r.provider_checksum, sizeBytes: r.size_bytes, sha256: r.sha256 }, opts);
      if (v.state === "ok") {
        found.add(r.shard_index);
        places.add(placeKey(c));
      } else if (opts.note !== false) await s.update("photos_shard", { id: r.id, state: "ok", path: r.path }, { state: v.state === "missing" ? "missing" : "suspect" });
    } catch {
      silent = true;
    }
  }
  return { complete: found.size === e.k + e.m, silent };
}

/**
 * Takes a shard away that is not needed: another holds the same one, or the photo
 * is kept whole again. In the order of removal.ts: say so, look again, ask the
 * provider of what is to stay, delete, forget. `whole` says whether the photo's
 * whole copies are as its rule wants them, asked of their providers now.
 */
export async function removeShard(env: Env, ctx: TenantContext, layout: Layout, row: ShardRow, by: { kept: boolean; whole: () => Promise<boolean>; /** With it goes how the photo was cut: it is whole again. */ last?: boolean }, requestId: string, now = Date.now()): Promise<{ done: true } | { done: false; why: "copies_missing" | "unreachable" }> {
  const s = indexScope(env, ctx);
  const open: Open = async (id) => (await connectionAdapter(env, ctx, id, requestId, { priority: 8 })).adapter;
  if (row.state !== "draining" && (await s.update("photos_shard", { id: row.id, state: row.state, path: row.path }, { state: "draining" })) === 0) return { done: true };
  const at = new Map(layout.conns.map((c) => [c.id, c]));
  const own = at.get(row.connection_id);
  const forget = () => s.atomically([...forgetShard(s, row, now), ...(by.last ? [s.deleteStatement("photos_erasure", { asset_id: row.asset_id })] : [])]);
  if (!own) return void (await forget()), { done: true };

  const others = (await s.select<ShardRow>("photos_shard", { asset_id: row.asset_id, shard_index: row.shard_index, state: "ok" }, { columns: SHARD_COLUMNS })).filter((r) => r.id !== row.id);
  let stays = false;
  let silent = false;
  for (const r of others) {
    const c = at.get(r.connection_id);
    if (stays || !c || c.state === "draining" || placeKey(c) === placeKey(own)) continue;
    try {
      const v = await verifyCopy(await open(r.connection_id), { path: r.path, providerChecksum: r.provider_checksum, sizeBytes: r.size_bytes, sha256: r.sha256 }, { read: false });
      if (v.state === "ok") stays = true;
      else await s.update("photos_shard", { id: r.id, state: "ok", path: r.path }, { state: v.state === "missing" ? "missing" : "suspect" });
    } catch {
      silent = true;
    }
  }
  if (!stays && !by.kept) stays = await by.whole();
  if (!stays) {
    // Off: it is what its provider says it is.
    try {
      const v = await verifyCopy(await open(row.connection_id), { path: row.path, providerChecksum: row.provider_checksum, sizeBytes: row.size_bytes, sha256: row.sha256 }, { read: false });
      await s.update("photos_shard", { id: row.id, state: "draining" }, { state: v.state === "ok" ? "ok" : v.state === "missing" ? "missing" : "suspect" });
    } catch {
      if (!goingShard(row)) await s.update("photos_shard", { id: row.id, state: "draining" }, { state: row.state });
    }
    return { done: false, why: silent ? "unreachable" : "copies_missing" };
  }
  await s.update("photos_shard", { id: row.id, state: "draining" }, { state: "trashed" });
  try {
    const { adapter, row: connection } = await connectionAdapter(env, ctx, row.connection_id, requestId, { priority: 8 });
    // Its name was ours alone, so whatever is there is what is left of the shard.
    if (connection.mode === "rw" && (await adapter.head(row.path))) {
      await adapter.delete(row.path);
      await giveBack(env, ctx, row.connection_id, row.size_bytes);
    }
    await fileIndex(env, ctx, row.connection_id).forget([{ path: row.path }]);
  } catch {
    return { done: false, why: "unreachable" };
  }
  await forget();
  return { done: true };
}

const forgetShard = (s: IndexScope, row: ShardRow, now: number): D1PreparedStatement[] => [s.deleteStatement("photos_shard", { id: row.id, state: { in: ["draining", "trashed"] } }), s.insertStatement("photos_change", { id: newId("chg", now), entity: "replica", entity_id: row.id, op: "delete", at: now })];
