import { Picker, type Evaluation, type HeldCopy, type Unplaced, whyNot } from "./plan.js";
import { placeKey } from "./policy.js";
import type { PlacementConnection, Spread, Strategy } from "./types.js";

// Where a photo's shards belong (PXP-12), and what it is worth to have them. k
// of the k+m give the photo back, so a shard is no copy: one for each
// connection, no two of a photo in one place, and as many different providers
// as there are.

export interface HeldShard {
  id: string;
  index: number;
  connectionId: string;
  state: "ok" | "bad";
}

export interface ShardPlan {
  /** Different shards that are right, each in a place of its own and not on a connection being emptied. */
  good: number;
  /** Different shards the photo could be made from, those on their way out and on a computer that is away included. */
  readable: number;
  missing: { index: number; target: string | null; replaces: string | null; reason: Unplaced | null }[];
  /** Shards that could go: another holds the same one. */
  extra: string[];
}

export function planShards(assetId: string, bytes: number, total: number, held: HeldShard[], conns: PlacementConnection[], pool: { members: string[]; strategy?: Strategy }, spread: Spread | null): ShardPlan {
  const byId = new Map(conns.map((c) => [c.id, c]));
  const picker = new Picker(assetId, bytes, spread);
  const good = new Map<number, HeldShard>();
  const places = new Set<string>();
  const readable = new Set<number>();
  const extra: HeldShard[] = [];
  for (const h of [...held].sort((a, b) => a.index - b.index || (a.id < b.id ? -1 : 1))) {
    const c = byId.get(h.connectionId);
    if (h.index >= total || !c || c.state === "removed" || h.state === "bad") {
      extra.push(h);
      continue;
    }
    readable.add(h.index);
    // A computer that has been off for days: the shard is not lost, and not relied on. When it is back there are two, and one goes; at once if it is being emptied.
    if (c.away && c.state !== "draining") continue;
    // Two in one place would be lost together: the second is to go somewhere else.
    if (c.state === "draining" || good.has(h.index) || places.has(placeKey(c))) extra.push(h);
    else {
      good.set(h.index, h);
      places.add(placeKey(c));
      picker.use(c);
    }
  }
  const members = pool.members.map((id) => byId.get(id)).filter((c) => c !== undefined);
  const missing: ShardPlan["missing"] = [];
  for (let index = 0; index < total; index++) {
    if (good.has(index)) continue;
    const bad = held.find((h) => h.index === index && h.state === "bad" && members.some((c) => c.id === h.connectionId));
    // Made good where it is, if that takes it.
    const c = (bad && picker.pick(members.filter((x) => x.id === bad.connectionId), pool.strategy)) || picker.pick(members, pool.strategy);
    if (c) {
      picker.use(c);
      places.add(placeKey(c));
    }
    const there = c && held.find((h) => h.state === "bad" && h.connectionId === c.id);
    missing.push({ index, target: c?.id ?? null, replaces: there?.id ?? null, reason: c ? null : whyNot(members.filter((x) => !places.has(placeKey(x))), bytes) });
  }
  return { good: good.size, readable: readable.size, missing, extra: extra.filter((h) => good.has(h.index) || h.index >= total).map((h) => h.id) };
}

/**
 * How many more losses, one at a time, until the photo is gone. A whole copy is
 * worth one; shards are worth one for each beyond k, and one for the k.
 */
export const lossesLeft = (whole: number, readable: number, k: number): number => whole + Math.max(0, readable - k + 1);

/** What a photo's copies come to, when it has shards or should have them. */
export function withShards(e: Evaluation, copies: HeldCopy[], conns: PlacementConnection[], s: { k: number; plan: ShardPlan; /** Its rule asks for them. */ wanted: boolean; /** It is to have whole copies too. */ wholeToo: boolean; /** Not all of its shards have a place, so it rests on its whole copies. */ unfit?: boolean }, now = Date.now()): Evaluation {
  const byId = new Map(conns.map((c) => [c.id, c]));
  const whole = copies.filter((c) => c.state === "ok" && byId.has(c.connectionId) && byId.get(c.connectionId)!.state !== "removed").length;
  const complete = s.wanted ? s.plan.missing.length === 0 : true;
  const alone = s.wanted && !s.wholeToo;
  const missing = alone ? [] : e.missing;
  const extra = alone ? (complete ? copies.filter((c) => !byId.get(c.connectionId)?.away || byId.get(c.connectionId)?.state === "draining").filter((c) => c.state === "bad" || !c.lockedUntil || c.lockedUntil <= now || byId.get(c.connectionId)?.state === "draining").map((c) => ({ copyId: c.id, connectionId: c.connectionId, why: "sharded" as const })) : []) : complete ? e.extra : s.unfit ? e.extra.filter((x) => x.why === "draining" || x.why === "bad") : [];
  const left = lossesLeft(whole, s.plan.readable, s.k);
  const done = complete && missing.length === 0;
  return {
    wanted: (alone ? 0 : e.wanted) + (s.wanted ? 1 : 0),
    held: (alone ? whole : e.held) + (s.plan.readable >= s.k ? 1 : 0),
    missing,
    extra,
    state: left === 0 ? "lost" : done ? "ok" : left === 1 ? "last_copy" : "under",
  };
}
