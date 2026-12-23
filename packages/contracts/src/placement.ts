// Wire types for placement (placement design §2): pools, policies, dry runs.
// Rules are the policy JSON as it is stored and as the console edits it (grand
// design §1.4), so their names are written with underscores.

export type PlacementStrategy = "rendezvous" | "priority_fill" | "balance" | "two_choices" | "latency";

/** Connections a policy's rule can name together (`pol_…`). */
export interface StoragePool {
  id: string;
  name: string;
  strategy: PlacementStrategy;
  connectionIds: string[];
  createdAt: string;
}

/** POST …/storage/pools; PATCH …/storage/pools/{pol} takes any of it. */
export interface StoragePoolInput {
  name: string;
  strategy?: PlacementStrategy;
  connectionIds: string[];
}

export interface PolicyMatch {
  /** Every photo. Stands alone, and does not mean thumbnails. */
  any?: true;
  kind?: "image" | "video" | "raw" | "live" | "thumbnail";
  /** "image/jpeg", or "image/*". */
  mime?: string;
  size_gt?: number;
  size_lt?: number;
  /** Days since it was taken. */
  age_gt_days?: number;
  album?: string;
  owner?: string;
  favourite?: boolean;
}

export interface PolicyRule {
  /** All of these must hold. */
  match: PolicyMatch;
  copies: { pool: string; count: number }[];
  /** What no two copies should share, where there is a choice; `provider` when left out. */
  spread?: "account" | "provider" | "location";
}

export interface PolicyProblem {
  /** Where in the rules, e.g. "rules[1].copies[0].pool". */
  at: string;
  problem: string;
}

/** Where a library's photos go (`plc_…`). The first rule that matches a photo counts; one that none matches follows the connections' roles. */
export interface StoragePolicy {
  id: string;
  name: string;
  /** Goes up with each change. */
  version: number;
  rules: PolicyRule[];
  /** Libraries that name no policy of their own follow this one. */
  isDefault: boolean;
  /** Allowed, but probably not meant. */
  warnings: PolicyProblem[];
  createdAt: string;
}

/** POST …/storage/policies; PATCH …/storage/policies/{plc} takes any of it. */
export interface StoragePolicyInput {
  name: string;
  rules: PolicyRule[];
  isDefault?: boolean;
  /** With PATCH: the version that was read. The change is refused if there is a newer one. */
  version?: number;
}

/** Why a copy has nowhere to go. */
export type UnplacedReason = "no_connection" | "connections_full" | "connections_unavailable" | "connections_read_only";

export interface PlannedAsset {
  assetId: string;
  /** Which rule, from 0; null when it goes by role. */
  rule: number | null;
  /** Connections, one for each copy. */
  targets: string[];
  wanted: number;
  /** Copies that would go to a spare, because their own connections are full. */
  spilled: number;
  underReplicated: boolean;
  reasons?: UnplacedReason[];
  /** Two copies would share what the rule keeps apart: there is no other place. */
  sharedDomain?: true;
}

/** POST …/storage/policies/{plc}:dry-run {rules?, libraryId?, sample?}, or …/storage/policies:dry-run with `rules` before any policy is saved. Nothing is moved. */
export interface PolicyDryRun {
  /** The newest photos of this person's libraries, as if they were added now. */
  assets: PlannedAsset[];
  /** Copies each connection would get. */
  byConnection: Record<string, number>;
  underReplicated: number;
  spilled: number;
  warnings: PolicyProblem[];
}

/** Why a photo is in the repair queue. */
export type RepairReason =
  /** It was changed; which copies it should have is about to be looked at. */
  | "check"
  | "copy_missing"
  /** A copy is not the photo any more. */
  | "copy_damaged"
  /** A copy it has not had yet: a new backup, another rule, an upload that got fewer than it should. */
  | "copy_wanted"
  /** It has its copies, but one is not where it belongs, or is one too many. */
  | "copy_moving"
  /** The photo is safe; a thumbnail of it lacks a copy. */
  | "thumbnails"
  /** No copy is left to copy from. */
  | "lost"
  | UnplacedReason;

/** A photo that has not got the copies it should have. */
export interface RepairItem {
  assetId: string;
  libraryId: string;
  /** Good copies it has, and how many more it should have. */
  held: number;
  missing: number;
  reason: RepairReason;
  /** Times a copy failed since it last worked. */
  attempts: number;
  /** Null when it is its turn now. */
  nextTryAt: string | null;
}

/** GET …/storage/repairs?reason=&cursor=: most urgent first, of the libraries this person is in. */
export interface RepairQueue {
  items: RepairItem[];
  /** Photos of the whole workspace, by reason. */
  counts: Partial<Record<RepairReason, number>>;
}
