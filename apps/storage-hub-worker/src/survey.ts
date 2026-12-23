import { indexScope, type Condition, type IndexScope, type TenantContext } from "@saas/photos-db";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, factsOf, type AssetRow } from "./facts.js";
import { canTake, evaluate, groupsFor, riskOf, ruleFor, watches, type CopyGroup, type Evaluation, type HeldCopy, type Layout, type Spread } from "./placement.js";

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
}
export const COPY_COLUMNS = ["id", "asset_id", "derivative_id", "connection_id", "path", "provider_checksum", "sha256", "size_bytes", "state", "locked_until"];

/** The photo's file, or one PixelRoll made of it: a thumbnail, a preview, a clip. */
export interface Item {
  derivative: { id: string; kind: string; mime: string } | null;
  copies: CopyRow[];
  e: Evaluation;
  /** Copies whose removal was begun; it is finished before anything else. */
  leaving: CopyRow[];
}

export interface Look {
  asset: AssetRow;
  original: Item;
  made: Item[];
  /** A made file no copy is left of: the pipeline makes it again. */
  remake: boolean;
}

export const held = (rows: CopyRow[]): HeldCopy[] =>
  rows.flatMap((r) => (r.state === "ok" || r.state === "missing" || r.state === "suspect" ? [{ id: r.id, connectionId: r.connection_id, state: r.state === "ok" ? ("ok" as const) : ("bad" as const), lockedUntil: r.locked_until }] : []));

/** Reasons for a photo to be in the queue, for people and the API. */
export type RepairReason =
  | "check" // changed; to be looked at
  | "copy_missing" // a copy was there and is gone
  | "copy_damaged" // a copy is not the photo any more
  | "copy_wanted" // a copy it never had: a new backup, another rule
  | "copy_moving" // has its copies, but not where they belong, or one too many
  | "thumbnails" // the photo is safe; a file made from it lacks a copy
  | "lost" // no copy is left to copy from
  | "no_connection"
  | "connections_full"
  | "connections_unavailable"
  | "connections_read_only";

const REMOVED = new Set(["draining", "spare", "bad"]);
/** Copies the keeper takes away by itself; what is merely outside the rules waits for a rebalance. */
export const removable = (i: Item) => i.e.extra.filter((x) => REMOVED.has(x.why));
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
  if (removable(l.original).length || l.original.leaving.length) return "copy_moving";
  return l.remake || l.made.some((m) => makeable(m).length || removable(m).length || m.leaving.length) ? "thumbnails" : null;
}

/** How many copies short a photo is, whatever else is still to be tidied. */
export const shortOf = (e: Evaluation): number => (e.state === "ok" ? 0 : Math.max(0, e.wanted - e.held));

export function queueRow(l: Look, reason: RepairReason, now: number): Record<string, string | number> {
  const { e, copies } = l.original;
  const missing = shortOf(e);
  const lost = copies.some((c) => c.state === "missing" || c.state === "suspect");
  const risk = reason === "lost" ? 99 : reason === "copy_moving" ? 65 : riskOf({ held: e.held, lost, missing: e.missing.length, favourite: l.asset.favourite === 1, trashed: l.asset.trashed_at !== null });
  return { asset_id: l.asset.id, library_id: l.asset.library_id, risk, held: e.held, missing, reason, updated_at: now };
}

/** Where a made file's copies belong: by a rule for thumbnails, or beside every copy of the photo where there is room for it. */
function madeGroups(layout: Layout, asset: AssetRow, albums: readonly string[], original: Item, rows: CopyRow[], now: number): { groups: CopyGroup[]; spread: Spread | null } {
  const facts = { ...factsOf(asset, albums), kind: "thumbnail" as const };
  if (ruleFor(layout.policyOf(asset.library_id), facts, now)) return groupsFor(layout.policyOf(asset.library_id), facts, layout.pools, layout.conns, now);
  const going = new Set(original.e.extra.map((x) => x.copyId));
  const beside = layout.conns.filter((c) => c.state !== "draining" && original.copies.some((o) => o.connection_id === c.id && o.state === "ok" && !going.has(o.id)) && (canTake(c, rows[0]!.size_bytes) || rows.some((r) => r.connection_id === c.id && r.state === "ok"))).map((c) => c.id);
  return { groups: beside.length ? [{ from: beside, count: beside.length }] : [], spread: null };
}

export async function albumsOf(s: IndexScope, layout: Layout, assetIds: string[]): Promise<(assetId: string) => string[]> {
  if (assetIds.length === 0 || ![...layout.policies.values()].some((p) => watches(p).albums)) return () => [];
  const rows = await s.select<{ asset_id: string; album_id: string }>("photos_album_asset", { asset_id: { in: assetIds } }, { columns: ["asset_id", "album_id"] });
  return (id) => rows.filter((r) => r.asset_id === id).map((r) => r.album_id);
}

/** Looks at these photos as they are now. Three or four queries, however many there are. */
export async function look(env: Env, ctx: TenantContext, layout: Layout, assets: AssetRow[], now = Date.now()): Promise<Look[]> {
  if (assets.length === 0) return [];
  const s = indexScope(env, ctx);
  const ids: Condition = { in: assets.map((a) => a.id) };
  const [originals, derived, albums] = await Promise.all([
    s.select<CopyRow>("photos_replica", { asset_id: ids }, { columns: COPY_COLUMNS }),
    s.select<{ id: string; asset_id: string; kind: string; mime: string | null }>("photos_derivative", { asset_id: ids }, { columns: ["id", "asset_id", "kind", "mime"] }),
    albumsOf(s, layout, assets.map((a) => a.id)),
  ]);
  const files = derived.length ? await s.select<CopyRow>("photos_replica", { derivative_id: { in: derived.map((d) => d.id) } }, { columns: COPY_COLUMNS }) : [];
  return assets.map((asset) => {
    const by = groupsFor(layout.policyOf(asset.library_id), factsOf(asset, albums(asset.id)), layout.pools, layout.conns, now);
    const copies = originals.filter((r) => r.asset_id === asset.id);
    const original: Item = { derivative: null, copies, e: evaluate(asset.id, asset.size_bytes, held(copies), layout.conns, by.groups, by.spread, now), leaving: copies.filter((c) => c.state === "draining") };
    const theirs = derived.filter((d) => d.asset_id === asset.id && files.some((f) => f.derivative_id === d.id));
    const made = theirs.map((d): Item => {
      const rows = files.filter((f) => f.derivative_id === d.id);
      const m = madeGroups(layout, asset, albums(asset.id), original, rows, now);
      return { derivative: { id: d.id, kind: d.kind, mime: d.mime ?? "application/octet-stream" }, copies: rows, e: evaluate(asset.id, rows[0]!.size_bytes, held(rows), layout.conns, m.groups, m.spread, now), leaving: rows.filter((c) => c.state === "draining") };
    });
    return { asset, original, made: made.filter((x) => x.e.state !== "lost"), remake: made.some((x) => x.e.state === "lost") && original.e.state !== "lost" };
  });
}

/**
 * Writes down what was seen: who is in the queue, who is out of it, and each
 * photo's state. `fresh` also ends any waiting: what a photo waited for may be
 * what changed.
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
    ...(fine.length ? [s.deleteStatement("photos_repair", { asset_id: { in: fine } })] : []),
    ...[...states].map(([state, ids]) => s.updateStatement("photos_asset", { id: { in: ids } }, { replica_state: state })),
  ];
  if (statements.length) await s.atomically(statements);
}

export const assetPage = (s: IndexScope, after: string, limit: number) => s.select<AssetRow>("photos_asset", { id: { gt: after } }, { columns: ASSET_COLUMNS, orderBy: [["id", "asc"]], limit });
