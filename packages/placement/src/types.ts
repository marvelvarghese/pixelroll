// What placement knows about the world. Pure data: storage-hub-worker reads it
// from the control shard and the ledger, tests make it up.

export type Role = "primary" | "backup" | "spare";
export type Spread = "account" | "provider" | "location";
export const STRATEGIES = ["rendezvous", "priority_fill", "balance", "two_choices", "latency"] as const;
export type Strategy = (typeof STRATEGIES)[number];

export interface PlacementConnection {
  id: string;
  role: Role;
  state: "active" | "paused" | "draining" | "removed";
  mode: "rw" | "ro" | "append" | "import";
  breaker: "closed" | "open" | "half_open";
  priority: number; // 1..9, higher is preferred
  /** The owner's own limit on what PixelRoll may keep there. */
  capBytes: number | null;
  /** Bytes in use plus bytes reserved, as the ledger knows them. */
  usedBytes: number;
  failureDomain: { provider?: string; account?: string; location?: string };
  /** What the provider last said is used and there in all, other people's files included. */
  quotaUsed?: number | null;
  quotaTotal?: number | null;
  latencyMs?: number | null;
  /**
   * It has not answered for longer than such a connection may be expected to: a
   * computer at home that has been off for days. Its copies are not lost, and
   * are not relied on.
   */
  away?: boolean;
  /** Where its files are, for telling two connections to one folder apart. Unknown counts as its own place. */
  rootPath?: string;
}

export interface CopyGroup {
  /** Which connections may hold this copy. */
  from: string[];
  count: number;
  /** The pool its connections are; none when they are a role's. */
  pool?: string;
  /** How its connections are ranked; rendezvous when left out. */
  strategy?: Strategy;
}

/** Above this share of a connection's space, new files go elsewhere while something else can take them. */
export const HIGH_WATER = 0.9;
/** A connection being relieved is emptied down to this. */
export const LOW_WATER = 0.8;
