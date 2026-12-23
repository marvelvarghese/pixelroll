import type { Rebalance } from "@saas/contracts/placement";
import { controlScope, indexScope, newId, type TenantContext } from "@saas/photos-db";
import { audit } from "./alerts.js";
import { tenant, type Actor } from "./connections.js";
import type { Env } from "./env.js";
import { ASSET_COLUMNS, type AssetRow } from "./facts.js";
import { errorResponse, successResponse } from "./http.js";
import { wakeKeeper } from "./keeper.js";
import { canTake, fillOf, LOW_WATER, moveFor, type Layout } from "./placement.js";
import { assetPage, held, look, reasonOf, type CopyRow, type Look } from "./survey.js";

// Rebalancing (placement design §1; PXP-9). Nothing moves because a connection
// was added. Copies move when somebody asks (`spread`), and off a connection
// that is over 90% full, down to 80%, by themselves (`relieve`).
//
// Here it is only decided which copies: each becomes a row of
// `photos_copy_move`, a few hundred at a time. The keeper does the rest as with
// any photo: the new copy first, then removal.ts for the old one.
//
//   GET|POST  …/storage/rebalances                {poolId?}
//   POST      …/storage/pools/{pol}:rebalance     the same, for one pool
//   POST      …/storage/rebalances/{rbl}:cancel   what has not begun to move stays

export const REBALANCES_RE = /^\/v1\/organizations\/([^/]+)\/storage\/rebalances$/;
export const REBALANCE_CANCEL_RE = /^\/v1\/organizations\/([^/]+)\/storage\/rebalances\/(rbl_[0-9A-HJKMNP-TV-Z]{26}):cancel$/;
export const POOL_REBALANCE_RE = /^\/v1\/organizations\/([^/]+)\/storage\/pools\/(pol_[0-9A-HJKMNP-TV-Z]{26}):rebalance$/;

/** Copies on their way to somewhere else at one time: a policy that changes meanwhile finds few. */
const AT_ONCE = 200;
const PAGE = 100;
/** Every copy was looked at; what is left is for the moves to end. No id sorts after it. */
const LOOKED = "~";

interface Row {
  id: string;
  pool_id: string | null;
  connection_id: string | null;
  reason: Rebalance["reason"];
  state: Rebalance["state"];
  after_id: string;
  planned: number;
  moved: number;
  bytes: number;
  freed: number;
  started_at: number;
  finished_at: number | null;
}

interface Move {
  replica_id: string;
  connection_id: string;
  to_connection_id: string | null;
  size_bytes: number;
  rebalance_id: string;
}

/** Decides on the next copies to move. True when there may be more to decide at once. */
export async function rebalanceStep(env: Env, ctx: TenantContext, layout: Layout): Promise<boolean> {
  const [s, c] = [indexScope(env, ctx), controlScope(env, ctx)];
  const job = await c.first<Row>("storage_rebalance", { state: "running" }, { orderBy: [["started_at", "asc"]] });
  if (!job) return false;
  let under = await s.select<Move>("photos_copy_move", {}, { limit: AT_ONCE });
  // Stopped between a copy's removal and its being counted; or the photo was deleted meanwhile.
  const there = new Set((await s.select<{ id: string }>("photos_replica", { id: { in: under.map((m) => m.replica_id) } }, { columns: ["id"] })).map((r) => r.id));
  for (const m of under.filter((x) => !there.has(x.replica_id))) await movedOne(env, ctx, m.rebalance_id, { id: m.replica_id, connection_id: m.connection_id, size_bytes: m.size_bytes });
  under = under.filter((m) => there.has(m.replica_id));
  if (under.length >= AT_ONCE) return false;
  const end = async (): Promise<boolean> => {
    if (under.some((m) => m.rebalance_id === job.id)) return false;
    await c.update("storage_rebalance", { id: job.id, state: "running" }, { state: "done", finished_at: Date.now() });
    return true; // there may be another behind it
  };
  if (job.after_id === LOOKED) return end();

  // As full as things will be once what is under way has moved.
  const conns = layout.conns.map((x) => ({ ...x }));
  const at = new Map(conns.map((x) => [x.id, x]));
  const shift = (from: string, to: string | null, bytes: number) => {
    const [f, t] = [at.get(from), to ? at.get(to) : undefined];
    if (f) f.usedBytes = Math.max(0, f.usedBytes - bytes);
    if (f?.quotaUsed != null) f.quotaUsed = Math.max(0, f.quotaUsed - bytes);
    if (t) t.usedBytes += bytes;
    if (t?.quotaUsed != null) t.quotaUsed += bytes;
  };
  for (const m of under) shift(m.connection_id, m.to_connection_id, m.size_bytes);
  const full = job.connection_id ? at.get(job.connection_id) : undefined;
  // Its provider can take days to notice what was deleted. We need not.
  if (full?.quotaUsed != null) full.quotaUsed = Math.max(0, full.quotaUsed - job.freed);
  const relieved = () => !full || full.state !== "active" || (fillOf(full) ?? 0) < LOW_WATER;
  if (job.connection_id && relieved()) return (await c.update("storage_rebalance", { id: job.id }, { after_id: LOOKED })), end();

  let assets: AssetRow[];
  let last: string | null;
  if (job.connection_id) {
    const rows = await s.select<{ id: string; asset_id: string }>("photos_replica", { connection_id: job.connection_id, asset_id: { not: null }, state: "ok", id: { gt: job.after_id } }, { columns: ["id", "asset_id"], orderBy: [["id", "asc"]], limit: PAGE });
    assets = await s.select<AssetRow>("photos_asset", { id: { in: rows.map((r) => r.asset_id) } }, { columns: ASSET_COLUMNS });
    last = rows.length === PAGE ? rows.at(-1)!.id : null;
  } else {
    assets = await assetPage(s, job.after_id, PAGE);
    last = assets.length === PAGE ? assets.at(-1)!.id : null;
  }

  const now = Date.now();
  const moves: { look: Look; row: CopyRow; to: string | null }[] = [];
  for (const l of await look(env, ctx, { ...layout, conns }, assets, now)) {
    if (job.connection_id && relieved()) {
      last = null;
      break;
    }
    // A shard has its place, and there is nothing to be gained by changing it.
    if (l.shards) continue;
    // One that wants something else first is left for another time.
    if (reasonOf(l) !== null && reasonOf(l) !== "thumbnails") continue;
    const m = moveFor(l.asset.id, l.asset.size_bytes, held(l.original.copies), conns, l.original.groups, l.original.spread, job.connection_id ? { relieve: job.connection_id } : { spread: true, pool: job.pool_id }, now);
    if (!m) continue;
    // Moving the person's own file would free nothing: it stays where it is.
    if (l.original.copies.find((x) => x.id === m.copyId)?.adopted) continue;
    moves.push({ look: l, row: l.original.copies.find((x) => x.id === m.copyId)!, to: m.to });
    shift(m.from, m.to, l.asset.size_bytes);
  }
  if (moves.length) {
    await s.atomically([
      s.insertManyStatement("photos_copy_move", moves.map((m) => ({ replica_id: m.row.id, asset_id: m.look.asset.id, connection_id: m.row.connection_id, to_connection_id: m.to, rebalance_id: job.id, size_bytes: m.row.size_bytes, created_at: now })), { skip: true }),
      s.upsertManyStatement("photos_repair", ["asset_id"], moves.map((m) => ({ asset_id: m.look.asset.id, library_id: m.look.asset.library_id, risk: 70, held: m.look.original.e.held, missing: 0, reason: "copy_moving", attempts: 0, not_before: 0, updated_at: now }))),
    ]);
  }
  await c.update("storage_rebalance", { id: job.id, state: "running" }, { after_id: last ?? LOOKED, planned: job.planned + moves.length });
  return true;
}

/** Forgets moves that make no sense any more: the other place takes nothing now, or the copy is wanted where it is. */
export async function dropMoves(env: Env, ctx: TenantContext, layout: Layout, l: Look): Promise<void> {
  const gone = l.moves.filter((m) => {
    const there = m.to !== null && l.original.copies.some((c) => c.connection_id === m.to && c.state === "ok");
    if (m.to !== null && !there) return !layout.conns.some((c) => c.id === m.to && canTake(c, l.asset.size_bytes));
    return l.original.e.missing.length === 0 && !l.original.e.extra.some((x) => x.copyId === m.replicaId);
  });
  if (gone.length === 0) return;
  await indexScope(env, ctx).delete("photos_copy_move", { replica_id: { in: gone.map((m) => m.replicaId) } });
  l.moves = l.moves.filter((m) => !gone.includes(m));
}

/** A copy has gone from where it was, and the photo has it elsewhere. */
export async function movedOne(env: Env, ctx: TenantContext, rebalanceId: string, row: Pick<CopyRow, "id" | "connection_id" | "size_bytes">): Promise<void> {
  const c = controlScope(env, ctx);
  const job = await c.first<Row>("storage_rebalance", { id: rebalanceId });
  // Counted before it is forgotten: one too many after a stop, never one that is not done.
  if (job) await c.update("storage_rebalance", { id: rebalanceId }, { moved: job.moved + 1, bytes: job.bytes + row.size_bytes, ...(job.connection_id === row.connection_id ? { freed: job.freed + row.size_bytes } : {}) });
  await indexScope(env, ctx).delete("photos_copy_move", { replica_id: row.id });
}

/** Starts one. Null when one for the same is still going. */
export async function beginRebalance(env: Env, ctx: TenantContext, v: { poolId?: string | null; connectionId?: string; askedBy?: string }): Promise<string | null> {
  const c = controlScope(env, ctx);
  if ((await c.count("storage_rebalance", { state: "running", pool_id: v.poolId ?? null, connection_id: v.connectionId ?? null })) > 0) return null;
  const now = Date.now();
  const id = newId("rbl", now);
  await c.insert("storage_rebalance", { id, pool_id: v.poolId ?? null, connection_id: v.connectionId ?? null, reason: v.connectionId ? "high_water" : "asked", asked_by: v.askedBy ?? null, started_at: now });
  await wakeKeeper(env, ctx.tenantId);
  return id;
}

const iso = (at: number) => new Date(at).toISOString();
const wire = (r: Row): Rebalance => ({ id: r.id, reason: r.reason, poolId: r.pool_id, connectionId: r.connection_id, state: r.state, planned: Math.max(r.planned, r.moved), moved: r.moved, bytes: r.bytes, startedAt: iso(r.started_at), finishedAt: r.finished_at === null ? null : iso(r.finished_at) });

export async function handleRebalances(request: Request, env: Env, org: string, given: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const c = controlScope(env, ctx);
  if (request.method === "GET") return successResponse((await c.select<Row>("storage_rebalance", {}, { orderBy: [["started_at", "desc"]], limit: 50 })).map(wire), requestId);
  const b = ((await request.json().catch(() => null)) ?? {}) as { poolId?: unknown };
  const poolId = given || (b.poolId ?? null);
  const pool = poolId === null ? null : await c.first<{ id: string; name: string }>("storage_pool", { id: String(poolId) });
  if (poolId !== null && !pool) return errorResponse("not_found", "No such pool", 404, requestId);
  const id = await beginRebalance(env, ctx, { poolId: pool?.id ?? null, askedBy: actor.id });
  if (!id) return errorResponse("conflict", "That is being rebalanced already", 409, requestId);
  await audit(env, ctx, "storage.rebalance.requested", { kind: "storage_rebalance", id, label: pool?.name ?? "All storage" }, pool ? `Rebalancing of storage pool "${pool.name}" asked for` : "Rebalancing of all storage asked for", { actor, requestId });
  return successResponse(wire((await c.first<Row>("storage_rebalance", { id }))!), requestId, 202);
}

export async function handleRebalanceCancel(env: Env, org: string, id: string, actor: Actor, requestId: string): Promise<Response> {
  const ctx = await tenant(env, org, actor.id, requestId);
  if (ctx instanceof Response) return ctx;
  const [s, c] = [indexScope(env, ctx), controlScope(env, ctx)];
  const now = Date.now();
  if ((await c.update("storage_rebalance", { id, state: "running" }, { state: "canceled", finished_at: now })) === 0) {
    return (await c.first("storage_rebalance", { id })) ? errorResponse("conflict", "It is over already", 409, requestId) : errorResponse("not_found", "No such rebalance", 404, requestId);
  }
  const ids = (await s.select<{ asset_id: string }>("photos_copy_move", { rebalance_id: id }, { columns: ["asset_id"], limit: AT_ONCE + PAGE })).map((m) => m.asset_id);
  await s.delete("photos_copy_move", { rebalance_id: id });
  await c.update("storage_transfer", { kind: "rebalance", state: "queued", asset_id: { in: ids } }, { state: "canceled", updated_at: now });
  await s.update("photos_repair", { asset_id: { in: ids } }, { not_before: 0 });
  await wakeKeeper(env, ctx.tenantId);
  return successResponse(wire((await c.first<Row>("storage_rebalance", { id }))!), requestId);
}
