import { type PlacementConnection, type Strategy } from "./types.js";

// Which connection first. Every strategy gives the same answer for the same
// photo and the same numbers, so any Worker computes it without a table.

/** cyrb53: a fast, well-mixed 53-bit string hash, mapped into (0, 1). */
export function hash01(s: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const h = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return (h + 0.5) / 2 ** 53;
}

/**
 * Weighted rendezvous score: -w / ln(u). Higher wins. The weight favours
 * higher priority; capacity is checked separately so a fuller connection does
 * not reshuffle everyone's order.
 */
export function rendezvousScore(assetId: string, conn: Pick<PlacementConnection, "id" | "priority">): number {
  const w = Math.max(1, Math.min(9, conn.priority));
  return -w / Math.log(hash01(`${assetId}:${conn.id}`));
}

/** How full it is, 0 to 1 and over, by its own limit or the provider's, whichever is nearer. Null when neither is known. */
export function fillOf(c: Pick<PlacementConnection, "capBytes" | "usedBytes" | "quotaUsed" | "quotaTotal">): number | null {
  const own = c.capBytes ? c.usedBytes / c.capBytes : null;
  const theirs = c.quotaTotal && c.quotaUsed != null ? c.quotaUsed / c.quotaTotal : null;
  return own === null ? theirs : theirs === null ? own : Math.max(own, theirs);
}

/** Later than any that was measured (and, unlike Infinity, it can be subtracted from itself). */
const SLOW = Number.MAX_SAFE_INTEGER;

type Order = (a: PlacementConnection, b: PlacementConnection) => number;
const byId: Order = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Emptier first. One without a limit has room for all we know; among those, the one holding less. */
const byFill: Order = (a, b) => (fillOf(a) ?? 0) - (fillOf(b) ?? 0) || a.usedBytes - b.usedBytes;

/**
 * - rendezvous: every photo has its own stable order; a connection that comes or
 *   goes changes only its own share. The default.
 * - priority_fill: the highest priority until it is nearly full, then the next.
 * - balance: the emptiest.
 * - two_choices: of two drawn for the photo, the emptier; then the next two. Close
 *   to balance, without every upload at once going to the same one.
 * - latency: the quickest to answer lately; one never measured comes last.
 */
export function rank(assetId: string, conns: PlacementConnection[], strategy: Strategy = "rendezvous"): PlacementConnection[] {
  const score = new Map(conns.map((c) => [c.id, rendezvousScore(assetId, c)]));
  const drawn: Order = (a, b) => score.get(b.id)! - score.get(a.id)! || byId(a, b);
  const order = [...conns].sort(drawn);
  switch (strategy) {
    case "rendezvous":
      return order;
    case "priority_fill":
      return order.sort((a, b) => b.priority - a.priority || byId(a, b));
    case "balance":
      return order.sort((a, b) => byFill(a, b) || drawn(a, b));
    case "latency":
      return order.sort((a, b) => (a.latencyMs ?? SLOW) - (b.latencyMs ?? SLOW) || drawn(a, b));
    case "two_choices": {
      const out: PlacementConnection[] = [];
      while (order.length > 1) {
        const [a, b] = order as [PlacementConnection, PlacementConnection];
        out.push(...order.splice(byFill(b, a) < 0 ? 1 : 0, 1));
      }
      return [...out, ...order];
    }
  }
}
