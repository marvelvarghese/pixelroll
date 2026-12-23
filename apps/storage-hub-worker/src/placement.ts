// Placement (design §1.4, placement design §2a): where an asset's guaranteed
// copies go. Pure functions; the PoolLedger Durable Object reserves the bytes.
//
// - Roles make the default rule: one copy on a primary, plus one on each
//   backup, spread across failure domains. Spares hold no guaranteed copy and
//   take spill when the connections in a group are full.
// - Within a group, connections are ranked by weighted rendezvous hashing
//   (highest random weight): every asset gets a stable order without a lookup
//   table, and adding or removing a connection moves only its share.
// - A target that cannot take the bytes (tripped, not active, full) is skipped
//   for the next in rank; with no candidate left the asset is under-replicated.

export type Role = "primary" | "backup" | "spare";
export type Spread = "account" | "provider" | "location";

export interface PlacementConnection {
  id: string;
  role: Role;
  state: "active" | "paused" | "draining" | "removed";
  mode: "rw" | "ro" | "append" | "import";
  breaker: "closed" | "open" | "half_open";
  priority: number; // 1..9, higher is preferred
  capBytes: number | null;
  /** Bytes in use plus bytes reserved, as the ledger knows them. */
  usedBytes: number;
  failureDomain: { provider?: string; account?: string; location?: string };
}

export interface CopyGroup {
  /** Which connections may hold this copy. */
  from: string[];
  count: number;
}

export interface PlacementPlan {
  /** Connections chosen, one per guaranteed copy, in group order. */
  targets: string[];
  wanted: number;
  /** Copies that went to a spare because their group was full. */
  spilled: number;
  /** True when fewer targets than wanted were found. */
  underReplicated: boolean;
}

/** cyrb53: a fast, well-mixed 53-bit string hash, mapped into (0, 1) for HRW. */
function hash01(s: string): number {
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

export function rank(assetId: string, conns: PlacementConnection[]): PlacementConnection[] {
  return [...conns].sort((a, b) => rendezvousScore(assetId, b) - rendezvousScore(assetId, a) || (a.id < b.id ? -1 : 1));
}

export function canTake(c: PlacementConnection, bytes: number): boolean {
  if (c.state !== "active" || c.breaker === "open") return false;
  if (c.mode !== "rw" && c.mode !== "append") return false;
  return c.capBytes === null || c.usedBytes + bytes <= c.capBytes;
}

function domainKey(c: PlacementConnection, spread: Spread | null): string | null {
  if (!spread) return null;
  const d = c.failureDomain;
  if (spread === "provider") return d.provider ?? `conn:${c.id}`;
  if (spread === "account") return `${d.provider ?? ""}/${d.account ?? c.id}`;
  return d.location ?? `conn:${c.id}`;
}

/** The role-based default rule (design §1.4): primaries, then each backup. */
export function roleGroups(conns: PlacementConnection[]): CopyGroup[] {
  // One being drained is on its way out: no new photo is owed a copy there.
  const live = conns.filter((c) => c.state !== "removed" && c.state !== "draining");
  const primaries = live.filter((c) => c.role === "primary").map((c) => c.id);
  const backups = live.filter((c) => c.role === "backup").map((c) => c.id);
  const groups: CopyGroup[] = [];
  if (primaries.length) groups.push({ from: primaries, count: 1 });
  if (backups.length) groups.push({ from: backups, count: backups.length });
  return groups;
}

/**
 * Places one asset. Groups are filled in order; within a group the rank is
 * rendezvous; a connection already holding a copy of this asset (`exclude`)
 * and a failure domain already used are skipped while an alternative exists.
 */
export function place(
  assetId: string,
  sizeBytes: number,
  conns: PlacementConnection[],
  groups: CopyGroup[] = roleGroups(conns),
  spread: Spread | null = "provider",
): PlacementPlan {
  const byId = new Map(conns.map((c) => [c.id, c]));
  const chosen: PlacementConnection[] = [];
  const usedDomains = new Set<string>();
  let spilled = 0;
  const wanted = Math.max(1, groups.reduce((n, g) => n + g.count, 0));

  const pick = (pool: PlacementConnection[]): PlacementConnection | null => {
    const free = rank(assetId, pool).filter((c) => !chosen.includes(c) && canTake(c, sizeBytes));
    const fresh = free.find((c) => {
      const k = domainKey(c, spread);
      return k === null || !usedDomains.has(k);
    });
    return fresh ?? free[0] ?? null;
  };

  const spares = conns.filter((c) => c.role === "spare");
  for (const g of groups) {
    const pool = g.from.map((id) => byId.get(id)).filter((c): c is PlacementConnection => Boolean(c));
    for (let i = 0; i < g.count; i++) {
      let c = pick(pool);
      if (!c) {
        c = pick(spares);
        if (c) spilled++;
      }
      if (!c) continue;
      chosen.push(c);
      const k = domainKey(c, spread);
      if (k) usedDomains.add(k);
    }
  }
  return { targets: chosen.map((c) => c.id), wanted, spilled, underReplicated: chosen.length < wanted };
}

/** The replica state an asset is in, from how many verified copies it has. */
export function replicaState(verified: number, wanted: number): "ok" | "under" | "last_copy" | "lost" {
  if (verified <= 0) return "lost";
  if (verified >= wanted) return "ok";
  return verified === 1 ? "last_copy" : "under";
}
