import type { RepairReason } from "@saas/contracts/placement";
import { adoptedAmong, indexScope, type Condition, type IndexScope, type TenantContext } from "@saas/photos-db";
import { shardBytes } from "@saas/storage-adapters";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, factsOf, type AssetRow } from "./facts.js";
import { canTake, evaluate, groupsFor, rank, planShards, riskOf, ruleFor, watches, withShards, type ErasureRule, type LockRule, type ShardPlan, type CopyGroup, type Evaluation, type HeldCopy, type Layout, type Spread, WHOLE_COPIES } from "./placement.js";

import { goingShard, heldShards, SHARD_COLUMNS, type ErasureRow, type ShardRow } from "./shards.js";

// Looking at photos: which copies each has, against those it should have
// (packages/placement, `evaluate`), and what that means for the repair queue
// (`photos_repair`). Nothing here talks to a provider; keeper.ts acts on it.

export interface CopyRow {
  id: string;
  asset_id: string | null;
  derivative_id: string | null;
  connection_id: string;
  path: string;
  provider_checksum: string | null;
  sha256: string | null;
  size_bytes: number;
  state: "pending" | "ok" | "suspect" | "missing" | "draining" | "trashed";
  locked_until: number | null;
  /** The person's own file, which was there before PixelRoll: counted as a copy, never touched. Set by `look`. */
  adopted?: boolean;
}
export const COPY_COLUMNS = ["id", "asset_id", "derivative_id", "connection_id", "path", "provider_checksum", "sha256", "size_bytes", "state", "locked_until"];

/** The photo's file, or one PixelRoll made of it: a thumbnail, a preview, a clip. */
export interface Item {
  derivative: { id: string; kind: string; mime: string } | null;
  copies: CopyRow[];
  e: Evaluation;
  /** Where its copies belong. */
  groups: CopyGroup[];
  spread: Spread | null;
  /** Copies whose removal was begun; it is finished before anything else. */
  leaving: CopyRow[];
}

export interface Look {
  asset: AssetRow;
  original: Item;
  made: Item[];
  /** Copies a rebalance wants somewhere else, or gone (`photos_copy_move`). */
  moves: { replicaId: string; to: string | null; rebalanceId: string }[];
  /** The copy that is to be locked at its provider, and how; none when it is, or cannot be. */
  lock: { copy: CopyRow; rule: LockRule; /** The photo was locked before: this copy only for what is left of that. */ until?: number } | null;
  /** When it is kept as shards, or is to be (shards.ts). */
  shards: Shards | null;
  /** A made file no copy is left of: the pipeline makes it again. */
  remake: boolean;
}

export interface Shards {
  rows: ShardRow[];
  /** How it is cut; null: not yet. */
  cut: ErasureRow | null;
  k: number;
  m: number;
  /** Its rule asks for shards. */
  wanted: boolean;
  /** And for no whole copy beside them. */
  alone: boolean;
  /** There are too few connections for all of them: until there are more, the photo is kept whole as it was when it was added. */
  unfit: boolean;
  /** Where its whole copies belong. */
  groups: CopyGroup[];
  plan: ShardPlan;
  /** Shards to take away: another holds the same one, or the photo is kept whole now. */
  extra: ShardRow[];
}

export const held = (rows: CopyRow[], going: ReadonlySet<string> = new Set()): HeldCopy[] =>
  rows.flatMap((r) => (r.state === "ok" || r.state === "missing" || r.state === "suspect" ? [{ id: r.id, connectionId: r.connection_id, state: r.state === "ok" ? ("ok" as const) : ("bad" as const), lockedUntil: r.locked_until, ...(going.has(r.id) ? { going: true } : {}) }] : []));

/**
 * Copies the keeper takes away. A photo's own that is merely outside the rules
 * stays until a rebalance says it is to go; a made file goes when it is beside
 * no copy of its photo any more.
 */
export const removable = (i: Item, moves: Look["moves"] = []) => i.e.extra.filter((x) => x.why !== "outside" || i.derivative !== null || moves.some((m) => m.replicaId === x.copyId));
/** Moves that still want their copy made. */
export const unmade = (l: Look) => l.moves.filter((m) => m.to !== null && !l.original.copies.some((c) => c.connection_id === m.to && c.state === "ok"));
export const makeable = (i: Item) => i.e.missing.filter((m) => m.target !== null);

export function reasonOf(l: Look): RepairReason | null {
  const { e, copies } = l.original;
  if (e.state === "lost") return "lost";
  const stuck = e.missing.find((m) => m.target === null);
  if (stuck && makeable(l.original).length === 0) return stuck.reason ?? "no_connection";
  if (e.missing.length) {
    if (e.held >= e.wanted) return "copy_moving";
    return copies.some((c) => c.state === "missing") ? "copy_missing" : copies.some((c) => c.state === "suspect") ? "copy_damaged" : "copy_wanted";
  }
  if (l.shards) {
    const { plan, extra, rows } = l.shards;
    if (l.shards.wanted && plan.missing.length) return plan.missing.every((m) => m.target === null) ? (plan.missing[0]!.reason ?? "no_connection") : "shards_wanted";
    if (extra.length || rows.some(goingShard)) return "shards_wanted";
  }
  if (l.lock) return "lock_wanted";
  if (l.moves.length || removable(l.original).length || l.original.leaving.length) return "copy_moving";
  return l.remake || l.made.some((m) => makeable(m).length || removable(m).length || m.leaving.length) ? "thumbnails" : null;
}

/** How many copies short a photo is, whatever else is still to be tidied. */
export const shortOf = (e: Evaluation): number => (e.state === "ok" ? 0 : Math.max(0, e.wanted - e.held));

export function queueRow(l: Look, reason: RepairReason, now: number): Record<string, string | number> {
  const { e, copies } = l.original;
  const short = l.shards?.wanted && l.shards.plan.missing.length ? 1 : 0;
  const missing = Math.max(shortOf(e), short);
  const lost = Boolean(l.shards?.rows.some((r) => r.state === "missing" || r.state === "suspect")) || copies.some((c) => c.state === "missing" || c.state === "suspect");
  const risk = reason === "lost" ? 99 : reason === "copy_moving" ? 65 : riskOf({ held: l.shards ? (e.state === "last_copy" ? 1 : 2) : e.held, lost, missing: e.missing.length + short, favourite: l.asset.favourite === 1, trashed: l.asset.trashed_at !== null });
  return { asset_id: l.asset.id, library_id: l.asset.library_id, risk, held: e.held, missing, reason, updated_at: now };
}

/** Where a made file's copies belong: by a rule for thumbnails, or beside every copy of the photo where there is room for it. */
function madeGroups(layout: Layout, asset: AssetRow, albums: readonly string[], original: Item, rows: CopyRow[], erasure: ErasureRule | undefined, now: number): { groups: CopyGroup[]; spread: Spread | null } {
  const facts = { ...factsOf(asset, albums), kind: "thumbnail" as const };
  if (ruleFor(layout.policyOf(asset.library_id), facts, now)) return groupsFor(layout.policyOf(asset.library_id), facts, layout.pools, layout.conns, now);
  // Of a photo that is no whole file anywhere there is nothing to be beside.
  if (erasure && original.groups.length === 0) return { groups: [{ from: layout.pools.get(erasure.pool)?.members ?? [], count: 2, pool: erasure.pool }], spread: "provider" };
  const going = new Set(original.e.extra.map((x) => x.copyId));
  const beside = layout.conns.filter((c) => c.state !== "draining" && !c.away && original.copies.some((o) => o.connection_id === c.id && o.state === "ok" && !going.has(o.id)) && (canTake(c, rows[0]!.size_bytes) || rows.some((r) => r.connection_id === c.id && r.state === "ok"))).map((c) => c.id);
  return { groups: beside.length ? [{ from: beside, count: beside.length }] : [], spread: null };
}

function shardsOf(layout: Layout, asset: AssetRow, by: { erasure?: ErasureRule; groups: CopyGroup[]; spread: Spread }, rows: ShardRow[], cut: ErasureRow | null, whole: number): Shards | null {
  if (!by.erasure && rows.length === 0) return null;
  const other = cut !== null && by.erasure !== undefined && (cut.k !== by.erasure.k || cut.m !== by.erasure.m);
  // One that was cut stays as it was cut.
  const { k, m } = (other && rows.length === 0 ? null : cut) ?? by.erasure ?? { k: 2, m: 1 };
  const pool = by.erasure ? layout.pools.get(by.erasure.pool) : undefined;
  const plan = planShards(asset.id, shardBytes({ k, sizeBytes: asset.size_bytes }), k + m, heldShards(rows), layout.conns, pool ?? { members: [] }, by.spread);
  // Not all of its shards have a place, and it is whole still.
  const stuck = by.erasure !== undefined && whole > 0 && plan.missing.some((x) => x.target === null);
  // Cut in a way that does not fit, under rules that say another now: it is kept whole while its shards go, and is then cut anew.
  const wanted = by.erasure !== undefined && !(stuck && other && rows.length > 0);
  const alone = by.erasure !== undefined && by.groups.length === 0;
  return {
    rows, cut, k, m, wanted, alone: wanted && alone && !stuck, unfit: wanted && stuck, plan, // While it rests on its whole copies, a shard with nowhere to move to need not keep a connection from being emptied.
    extra: wanted ? rows.filter((r) => plan.extra.includes(r.id) || (stuck && !goingShard(r) && layout.conns.some((c) => c.id === r.connection_id && c.state === "draining"))) : [],
    groups: alone && stuck ? [{ from: pool?.members ?? [], count: WHOLE_COPIES, pool: by.erasure!.pool }] : by.groups,
  };
}

/** What a photo's lock in a pool is, from when it was first set. */
type AssetLock = { asset_id: string; pool_id: string; locked_until: number; mode: LockRule["mode"] };

/**
 * One copy in the rule's pool is locked, once. It counts from when it was locked,
 * so days that were changed since are for photos locked from then on. A copy made
 * later, because one was damaged or moved, is locked until the date the photo's
 * lock had (`photos_asset_lock`) and not at all after it: nobody agreed to more.
 */
function toLock(layout: Layout, assetId: string, copies: CopyRow[], rule: LockRule | undefined, before: AssetLock | undefined, now: number): Look["lock"] {
  const members = rule ? (layout.pools.get(rule.pool)?.members ?? []) : [];
  // The person's own file is not ours to lock: they could not delete it any more.
  const there = copies.filter((c) => members.includes(c.connection_id) && !c.adopted);
  if (!rule || there.some((c) => c.locked_until !== null && c.state === "ok")) return null;
  if (before && before.locked_until <= now) return null;
  const may = layout.conns.filter((c) => c.state === "active" && (c.mode === "rw" || c.mode === "append") && layout.lockable.get(c.id) !== false && there.some((r) => r.connection_id === c.id && r.state === "ok"));
  const first = rank(assetId, may)[0];
  return first ? { copy: there.find((r) => r.connection_id === first.id)!, rule: before ? { ...rule, mode: before.mode } : rule, ...(before ? { until: before.locked_until } : {}) } : null;
}

export async function albumsOf(s: IndexScope, layout: Layout, assetIds: string[]): Promise<(assetId: string) => string[]> {
  if (assetIds.length === 0 || ![...layout.policies.values()].some((p) => watches(p).albums)) return () => [];
  const rows = await s.select<{ asset_id: string; album_id: string }>("photos_album_asset", { asset_id: { in: assetIds } }, { columns: ["asset_id", "album_id"] });
  return (id) => rows.filter((r) => r.asset_id === id).map((r) => r.album_id);
}

/** Looks at these photos as they are now. A few queries, however many there are. */
export async function look(env: Env, ctx: TenantContext, layout: Layout, assets: AssetRow[], now = Date.now()): Promise<Look[]> {
  if (assets.length === 0) return [];
  const s = indexScope(env, ctx);
  const ids: Condition = { in: assets.map((a) => a.id) };
  const [originals, derived, albums, shards, cuts, locks, adopted] = await Promise.all([
    s.select<CopyRow>("photos_replica", { asset_id: ids }, { columns: COPY_COLUMNS }),
    s.select<{ id: string; asset_id: string; kind: string; mime: string | null }>("photos_derivative", { asset_id: ids }, { columns: ["id", "asset_id", "kind", "mime"] }),
    albumsOf(s, layout, assets.map((a) => a.id)),
    s.select<ShardRow>("photos_shard", { asset_id: ids }, { columns: SHARD_COLUMNS }),
    s.select<ErasureRow>("photos_erasure", { asset_id: ids }),
    [...layout.policies.values()].some((p) => p.rules.some((r) => r.lock)) ? s.select<AssetLock>("photos_asset_lock", { asset_id: ids }, { columns: ["asset_id", "pool_id", "locked_until", "mode"] }) : [],
    adoptedAmong(s, assets.map((a) => a.id)),
  ]);
  const moves = await s.select<{ replica_id: string; asset_id: string; to_connection_id: string | null; rebalance_id: string }>("photos_copy_move", { asset_id: ids }, { columns: ["replica_id", "asset_id", "to_connection_id", "rebalance_id"] });
  const files = derived.length ? await s.select<CopyRow>("photos_replica", { derivative_id: { in: derived.map((d) => d.id) } }, { columns: COPY_COLUMNS }) : [];
  for (const r of originals) if (adopted(r)) r.adopted = true;
  return assets.map((asset) => {
    const by = groupsFor(layout.policyOf(asset.library_id), factsOf(asset, albums(asset.id)), layout.pools, layout.conns, now);
    const copies = originals.filter((r) => r.asset_id === asset.id);
    const mine = moves.filter((m) => m.asset_id === asset.id && copies.some((c) => c.id === m.replica_id)).map((m) => ({ replicaId: m.replica_id, to: m.to_connection_id, rebalanceId: m.rebalance_id }));
    const sharded = shardsOf(layout, asset, by, shards.filter((r) => r.asset_id === asset.id), cuts.find((c) => c.asset_id === asset.id) ?? null, copies.filter((c) => c.state === "ok" && layout.conns.some((x) => x.id === c.connection_id)).length);
    const groups = sharded?.groups ?? by.groups;
    const original: Item = { derivative: null, copies, groups, spread: by.spread, e: evaluate(asset.id, asset.size_bytes, held(copies, new Set(mine.map((m) => m.replicaId))), layout.conns, groups, by.spread, now), leaving: copies.filter((c) => c.state === "draining" || c.state === "trashed") };
    if (sharded) {
      original.e = withShards(original.e, held(copies), layout.conns, { k: sharded.k, plan: sharded.plan, wanted: sharded.wanted, wholeToo: !sharded.alone, unfit: sharded.unfit }, now);
      // Kept whole again: they go when all of its copies are there.
      if (!sharded.wanted && original.e.missing.length === 0 && original.e.held > (sharded.plan.readable >= sharded.k ? 1 : 0)) sharded.extra = sharded.rows.filter((r) => !goingShard(r));
    }
    const theirs = derived.filter((d) => d.asset_id === asset.id && files.some((f) => f.derivative_id === d.id));
    const made = theirs.map((d): Item => {
      const rows = files.filter((f) => f.derivative_id === d.id);
      const m = madeGroups(layout, asset, albums(asset.id), original, rows, by.erasure, now);
      return { derivative: { id: d.id, kind: d.kind, mime: d.mime ?? "application/octet-stream" }, copies: rows, groups: m.groups, spread: m.spread, e: evaluate(asset.id, rows[0]!.size_bytes, held(rows), layout.conns, m.groups, m.spread, now), leaving: rows.filter((c) => c.state === "draining" || c.state === "trashed") };
    });
    return { asset, original, lock: toLock(layout, asset.id, copies, by.lock, locks.find((x) => x.asset_id === asset.id && x.pool_id === by.lock?.pool), now), shards: sharded, moves: mine, made: made.filter((x) => x.e.state !== "lost"), remake: made.some((x) => x.e.state === "lost") && original.e.state !== "lost" };
  });
}

/**
 * Writes down what was seen: who is in the queue, who is out of it, and each
 * photo's state. `fresh` also ends any waiting: what a photo waited for may be
 * what changed. `now` is from before the photos were read: a photo that was put
 * in the queue since then stays there, whatever it looked like.
 */
export async function note(s: IndexScope, looks: Look[], now: number, opts: { fresh?: boolean; gone?: string[] } = {}): Promise<void> {
  const rows: Record<string, string | number>[] = [];
  const fine = [...(opts.gone ?? [])];
  const states = new Map<string, string[]>();
  for (const l of looks) {
    const reason = reasonOf(l);
    if (reason) rows.push({ ...queueRow(l, reason, now), ...(opts.fresh ? { attempts: 0, not_before: 0 } : {}) });
    else fine.push(l.asset.id);
    const { state } = l.original.e;
    if (state !== l.asset.replica_state) states.set(state, [...(states.get(state) ?? []), l.asset.id]);
  }
  const statements = [
    ...(rows.length ? [s.upsertManyStatement("photos_repair", ["asset_id"], rows)] : []),
    ...(fine.length ? [s.deleteStatement("photos_repair", { asset_id: { in: fine }, updated_at: { lte: now } })] : []),
    ...[...states].map(([state, ids]) => s.updateStatement("photos_asset", { id: { in: ids } }, { replica_state: state })),
  ];
  if (statements.length) await s.atomically(statements);
}

export const assetPage = (s: IndexScope, after: string, limit: number) => s.select<AssetRow>("photos_asset", { id: { gt: after } }, { columns: ASSET_COLUMNS, orderBy: [["id", "asc"]], limit });
