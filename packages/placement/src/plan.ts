import { domainKey, placeKey, roleGroups } from "./policy.js";
import { fillOf, rank } from "./rank.js";
import { HIGH_WATER, LOW_WATER, type CopyGroup, type PlacementConnection, type Spread } from "./types.js";

// Where a new photo's copies go (`place`), and what an existing photo is
// missing or has too much of (`evaluate`). Pure: the ledger reserves the bytes
// and the transfer queue moves them.
//
// Filter, rank, reserve, spill. A connection that cannot take the bytes is
// passed over for the next in rank; one nearly full comes after the others; a
// place already used comes last. A group that is full spills to a spare. With
// no candidate left, the photo is under-replicated and says why.

/** Why a copy has nowhere to go. */
export type Unplaced =
  /** No connection is meant to hold it. */
  | "no_connection"
  | "connections_full"
  /** Paused, or not answering. */
  | "connections_unavailable"
  | "connections_read_only";

export interface PlacementPlan {
  /** Connections chosen, one per guaranteed copy, in group order. */
  targets: string[];
  wanted: number;
  /** Copies that went to a spare because their group was full. */
  spilled: number;
  /** True when fewer targets than wanted were found. */
  underReplicated: boolean;
  /** Why, for each copy without a target. */
  reasons?: Unplaced[];
  /** Two copies share what `spread` keeps apart: there was no other place. */
  sharedDomain?: true;
}

export function hasRoom(c: PlacementConnection, bytes: number): boolean {
  if (c.capBytes !== null && c.usedBytes + bytes > c.capBytes) return false;
  return !c.quotaTotal || c.quotaUsed == null || c.quotaUsed + bytes <= c.quotaTotal;
}

export function canTake(c: PlacementConnection, bytes: number): boolean {
  if (c.state !== "active" || c.breaker === "open" || c.away) return false;
  if (c.mode !== "rw" && c.mode !== "append") return false;
  return hasRoom(c, bytes);
}

export function whyNot(pool: PlacementConnection[], bytes: number): Unplaced {
  const live = pool.filter((c) => c.state !== "removed" && c.state !== "draining");
  if (live.length === 0) return "no_connection";
  const writable = live.filter((c) => c.mode === "rw" || c.mode === "append");
  if (writable.length === 0) return "connections_read_only";
  const answering = writable.filter((c) => c.state === "active" && c.breaker !== "open" && !c.away);
  if (answering.length === 0) return "connections_unavailable";
  return answering.every((c) => !hasRoom(c, bytes)) ? "connections_full" : "no_connection";
}

/** Picks connections for copies of one photo, remembering what is taken. */
export class Picker {
  private readonly places = new Set<string>();
  private readonly domains = new Set<string>();
  shared = false;

  constructor(
    private readonly assetId: string,
    private readonly bytes: number,
    private readonly spread: Spread | null,
  ) {}

  /** This connection holds a copy, or is about to. */
  use(c: PlacementConnection): void {
    this.places.add(placeKey(c));
    if (!this.spread) return;
    const d = domainKey(c, this.spread);
    if (this.domains.has(d)) this.shared = true;
    this.domains.add(d);
  }

  pick(pool: PlacementConnection[], strategy: CopyGroup["strategy"]): PlacementConnection | null {
    const free = rank(this.assetId, pool, strategy).filter((c) => !this.places.has(placeKey(c)) && canTake(c, this.bytes));
    // A stable sort: within each step the strategy's order stands.
    const step = (c: PlacementConnection) => (this.spread && this.domains.has(domainKey(c, this.spread)) ? 2 : 0) + ((fillOf(c) ?? 0) >= HIGH_WATER ? 1 : 0);
    return free.sort((a, b) => step(a) - step(b))[0] ?? null;
  }
}

export const members = (g: CopyGroup, byId: ReadonlyMap<string, PlacementConnection>) => g.from.map((id) => byId.get(id)).filter((c): c is PlacementConnection => c !== undefined);
export const wantedOf = (groups: CopyGroup[]): number => Math.max(1, groups.reduce((n, g) => n + g.count, 0));
const slotsOf = (groups: CopyGroup[]): CopyGroup[] => groups.flatMap((g) => Array.from({ length: g.count }, () => g));

/**
 * Finds a connection for slot `i`. Pools can share connections, so when all of
 * the slot's own are taken, one may be had from another slot that can do with
 * something else. `at[j]` is the connection filling slot j. Returns what was
 * newly picked, or null.
 */
function settle(i: number, slots: CopyGroup[], at: (string | null)[], choose: (g: CopyGroup) => PlacementConnection | null, tried = new Set<number>()): PlacementConnection | null {
  tried.add(i);
  const direct = choose(slots[i]!);
  if (direct) {
    at[i] = direct.id;
    return direct;
  }
  for (let j = 0; j < slots.length; j++) {
    const theirs = at[j];
    if (tried.has(j) || !theirs || !slots[i]!.from.includes(theirs)) continue;
    const other = settle(j, slots, at, choose, tried);
    if (!other) continue;
    at[i] = theirs;
    return other;
  }
  return null;
}

/** Places one new photo. */
export function place(assetId: string, sizeBytes: number, conns: PlacementConnection[], groups: CopyGroup[] = roleGroups(conns), spread: Spread | null = "provider"): PlacementPlan {
  const byId = new Map(conns.map((c) => [c.id, c]));
  const picker = new Picker(assetId, sizeBytes, spread);
  const spares = conns.filter((c) => c.role === "spare");
  const slots = slotsOf(groups);
  const at: (string | null)[] = slots.map(() => null);
  const targets: string[] = [];
  const reasons: Unplaced[] = groups.length ? [] : ["no_connection"];
  let spilled = 0;
  slots.forEach((g, i) => {
    let c = settle(i, slots, at, (x) => picker.pick(members(x, byId), x.strategy));
    if (!c && (c = picker.pick(spares, "rendezvous"))) spilled++;
    if (!c) return void reasons.push(whyNot(members(g, byId).filter((x) => !targets.includes(x.id)), sizeBytes));
    picker.use(c);
    targets.push(c.id);
  });
  const wanted = wantedOf(groups);
  return { targets, wanted, spilled, underReplicated: targets.length < wanted, ...(reasons.length ? { reasons } : {}), ...(picker.shared ? { sharedDomain: true } : {}) };
}

/** A copy a photo has, as its row says. */
export interface HeldCopy {
  id: string;
  connectionId: string;
  /** ok: it was there and right when last looked at. bad: missing or damaged. */
  state: "ok" | "bad";
  lockedUntil?: number | null;
  /** It is to go once another takes its place: it fills one only when nothing else does. */
  going?: boolean;
}

export interface Missing {
  /** Where the copy should be made; null when nowhere can take it. */
  target: string | null;
  /** The bad copy it takes the place of, on the same connection. */
  replaces: string | null;
  spilled: boolean;
  reason: Unplaced | null;
}

export interface Extra {
  copyId: string;
  connectionId: string;
  /** Its connection is being emptied; it is a spare that is not needed; no rule puts a copy there; or it is missing or damaged and another took its place; or the photo is kept as shards now. */
  why: "draining" | "spare" | "outside" | "bad" | "sharded";
}

export interface Evaluation {
  wanted: number;
  /** Whole copies that count: right when last seen, each in a place of its own, not on a connection being emptied. */
  held: number;
  /** Copies still to be made. Empty when the photo is as it should be. */
  missing: Missing[];
  /** Copies that could go. Only once `missing` is empty, and only after the others are looked at again. */
  extra: Extra[];
  state: "ok" | "under" | "last_copy" | "lost";
}

/**
 * Compares the copies a photo has with those it should have. A copy where the
 * rule wants it fills one of the rule's places. A copy anywhere else fills one
 * only while nothing the rule names can take the file, so that a full pool does
 * not look like a loss and is made good when there is room.
 */
export function evaluate(assetId: string, sizeBytes: number, copies: HeldCopy[], conns: PlacementConnection[], groups: CopyGroup[], spread: Spread | null = "provider", now = Date.now()): Evaluation {
  const byId = new Map(conns.map((c) => [c.id, c]));
  const picker = new Picker(assetId, sizeBytes, spread);
  // Each place once: two connections to one folder show one file twice.
  const good = new Map<string, HeldCopy>();
  const leaving: HeldCopy[] = [];
  // On a connection that has been away for too long: another copy is made, and
  // these are there again when it is back. One that is being emptied is given up.
  const gone = new Set<string>();
  for (const c of copies) {
    const conn = byId.get(c.connectionId);
    if (c.state !== "ok" || !conn || conn.state === "removed") continue;
    if (conn.away) gone.add(placeKey(conn));
    if (conn.state === "draining") leaving.push(c);
    else if (conn.away) continue;
    else if (!good.has(placeKey(conn))) good.set(placeKey(conn), c);
  }
  const free = new Set([...good.values()].sort((a, b) => Number(a.going ?? false) - Number(b.going ?? false)));
  for (const c of free) picker.use(byId.get(c.connectionId)!);

  // Fill the rule's places with the copies there are; one copy may have to give
  // up its place to another that fits nowhere else.
  const slots = slotsOf(groups);
  const at: (string | null)[] = slots.map(() => null);
  const fill = (connectionId: string, tried: Set<number>): boolean =>
    slots.some((g, i) => {
      if (tried.has(i) || !g.from.includes(connectionId)) return false;
      tried.add(i);
      if (at[i] && !fill(at[i]!, tried)) return false;
      at[i] = connectionId;
      return true;
    });
  for (const c of [...free]) if (fill(c.connectionId, new Set())) free.delete(c);

  const spares = conns.filter((c) => c.role === "spare");
  const bad = copies.filter((c) => c.state === "bad");
  const missing: Missing[] = [];
  const add = (target: PlacementConnection, spilled: boolean) => {
    picker.use(target);
    missing.push({ target: target.id, replaces: bad.find((b) => b.connectionId === target.id)?.id ?? null, spilled, reason: null });
  };
  slots.forEach((g, i) => {
    if (at[i]) return;
    const pool = members(g, byId);
    // A bad copy is made good where it is, before anything else is thought of.
    const again = pool.filter((c) => bad.some((b) => b.connectionId === c.id));
    const c = picker.pick(again, g.strategy) ?? settle(i, slots, at, (x) => picker.pick(members(x, byId), x.strategy));
    if (c) return add(c, false);
    // Nothing the rule names can take it. A copy that is elsewhere will do meanwhile.
    const elsewhere = free.values().next();
    if (!elsewhere.done) return void free.delete(elsewhere.value);
    const spare = picker.pick(spares, "rendezvous");
    if (spare) return add(spare, true);
    const held = new Set([...good.values()].map((h) => h.connectionId));
    missing.push({ target: null, replaces: null, spilled: false, reason: whyNot(pool.filter((x) => !held.has(x.id)), sizeBytes) });
  });
  const wanted = wantedOf(groups);
  if (groups.length === 0) {
    // Only spares are left: one copy is kept all the same.
    const keep = free.values().next();
    if (!keep.done) free.delete(keep.value);
    else missing.push({ target: null, replaces: null, spilled: false, reason: "no_connection" });
  }

  const extra: Extra[] = [];
  if (missing.length === 0 && good.size > 0) {
    const may = (c: HeldCopy) => !c.lockedUntil || c.lockedUntil <= now;
    // The provider holds a locked file; PixelRoll still need not count on it, and forgets it (removal.ts).
    for (const c of bad) extra.push({ copyId: c.id, connectionId: c.connectionId, why: "bad" });
    for (const c of leaving) extra.push({ copyId: c.id, connectionId: c.connectionId, why: "draining" });
    for (const c of free) if (may(c)) extra.push({ copyId: c.id, connectionId: c.connectionId, why: byId.get(c.connectionId)!.role === "spare" ? "spare" : "outside" });
  }
  // What is on a connection being emptied is still a copy until it is gone. What
  // is on one that is away is too, but is not enough to call the photo safe.
  const away = [...gone].filter((p) => !good.has(p)).length;
  const seen = good.size + leaving.filter((c) => !byId.get(c.connectionId)!.away).length;
  const state = replicaState(seen + away, wanted);
  return { wanted, held: good.size, missing, extra, state: state === "ok" && seen < wanted ? (seen + away === 1 ? "last_copy" : "under") : state };
}

export interface Move {
  copyId: string;
  from: string;
  /** Null: no rule puts a copy there, so it only has to go. */
  to: string | null;
}

/** A move has to be worth it: this much of a connection's space, between the two. */
const WORTH = 0.05;

/**
 * Whether one of a photo's copies would be better somewhere else in its group.
 *
 * `relieve`: off this connection, which is too full, to one that is not.
 * `spread`: to where its pool's strategy would put it now. For rendezvous that
 * is the photo's own first choices, so that a new connection gets its share and
 * the same photos would move again never; for the others it is judged by what
 * they go by, with a margin, so that two connections do not trade photos back
 * and forth. Copies that no rule asks for go.
 *
 * One move at a time for a photo, and none while it lacks a copy.
 */
export function moveFor(assetId: string, sizeBytes: number, copies: HeldCopy[], conns: PlacementConnection[], groups: CopyGroup[], spread: Spread | null, want: { relieve: string } | { spread: true; pool?: string | null }, now = Date.now()): Move | null {
  const e = evaluate(assetId, sizeBytes, copies, conns, groups, spread, now);
  if (e.missing.length || copies.some((c) => c.going)) return null;
  const byId = new Map(conns.map((c) => [c.id, c]));
  const at = new Map(copies.filter((c) => c.state === "ok").map((c) => [c.connectionId, c]));
  const free = (c: HeldCopy | undefined): c is HeldCopy => c !== undefined && !(c.lockedUntil && c.lockedUntil > now) && byId.get(c.connectionId)?.mode === "rw" && !byId.get(c.connectionId)!.away;
  const room = (c: PlacementConnection) => canTake(c, sizeBytes) && (fillOf(c) ?? 0) + (c.capBytes ? sizeBytes / c.capBytes : 0) < LOW_WATER;
  const places = new Set([...at.keys()].map((id) => byId.get(id)).filter((c) => c !== undefined).map(placeKey));
  /** Domains of the other copies: a move must not put two together that were apart. */
  const apart = (from: string, to: PlacementConnection) => {
    if (!spread) return true;
    const others = [...at.keys()].filter((id) => id !== from).map((id) => domainKey(byId.get(id)!, spread));
    return !others.includes(domainKey(to, spread)) || others.includes(domainKey(byId.get(from)!, spread));
  };

  if ("relieve" in want) {
    const copy = at.get(want.relieve);
    const from = byId.get(want.relieve);
    if (!free(copy) || !from) return null;
    for (const g of groups.filter((x) => x.from.includes(from.id))) {
      const to = rank(assetId, members(g, byId), g.strategy).find((c) => !places.has(placeKey(c)) && room(c) && apart(from.id, c));
      if (to) return { copyId: copy.id, from: from.id, to: to.id };
    }
    return null;
  }

  const outside = e.extra.find((x) => x.why === "outside" && free(at.get(x.connectionId)));
  if (outside && !want.pool) return { copyId: outside.copyId, from: outside.connectionId, to: null };
  for (const g of groups) {
    if (want.pool && g.pool !== want.pool) continue;
    const strategy = g.strategy ?? "rendezvous";
    const order = rank(assetId, members(g, byId).filter((c) => at.has(c.id) || (room(c) && !places.has(placeKey(c)))), strategy);
    const better = (from: PlacementConnection, to: PlacementConnection): boolean => {
      if (strategy === "rendezvous") return true; // it is ahead in the photo's own order
      if (strategy === "priority_fill") return to.priority > from.priority;
      return strategy !== "latency" && (fillOf(from) ?? 0) - (fillOf(to) ?? 0) > WORTH;
    };
    // The first it is not on, for the last it is on that comes after it.
    for (const [i, to] of order.entries()) {
      if (at.has(to.id)) continue;
      const from = order.slice(i + 1).reverse().find((c) => free(at.get(c.id)) && apart(c.id, to) && better(c, to));
      if (from) return { copyId: at.get(from.id)!.id, from: from.id, to: to.id };
    }
  }
  return null;
}

/** The replica state an asset is in, from how many verified copies it has. */
export function replicaState(verified: number, wanted: number): "ok" | "under" | "last_copy" | "lost" {
  if (verified <= 0) return "lost";
  if (verified >= wanted) return "ok";
  return verified === 1 ? "last_copy" : "under";
}

/**
 * How urgent a photo's repair is; lower goes first. A photo that lost a copy
 * and has one left jumps the queue. Copies that never were (a new backup) wait
 * for those that were lost, made files wait for photos, and what is in the
 * trash waits for all. Favourites go first within each. The caller breaks ties
 * by age, oldest first.
 */
export function riskOf(e: { held: number; lost: boolean; missing: number; favourite: boolean; trashed: boolean }): number {
  const base = e.missing === 0 ? 80 : (e.lost ? 0 : 40) + (e.held <= 1 ? 0 : 20);
  return base + (e.trashed ? 10 : 0) + (e.favourite ? 0 : 5);
}
