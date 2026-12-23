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
  /** With PATCH: needed when a policy locks in this pool with `compliance`, and its strategy or connections change. Its last bucket that can lock is not to be taken out while a policy locks there (400 `policy_invalid`). */
  acceptCompliance?: boolean;
  /** With `acceptCompliance`: what the person saw (`details.policies`). The change is refused (`conflict`) if one of them is no longer that version. */
  acceptedPolicies?: Pick<CompliancePolicy, "id" | "version">[];
}

/** A policy that locks so that nobody can take it off, in `details.policies` of `confirmation_required` and `conflict`. */
export interface CompliancePolicy {
  id: string;
  name: string;
  version: number;
  /** For how many days: the most of its rules, for a pool of those that lock in it. */
  days: number;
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
  /**
   * Object Lock: the provider keeps the copy in this pool, whoever asks it to
   * delete it, for so many days from when it was locked. Only for buckets made
   * with Object Lock. `governance` can be taken off by an account with a special
   * permission; `compliance` by nobody, not even the bucket's owner, so a policy
   * with it is refused without `acceptCompliance`. So is each call by which such
   * rules come to count for other photos: PATCH …/storage/policies/{plc} with
   * `rules` or `isDefault: true`, PATCH …/storage/pools/{pol} with another
   * `strategy` or other `connectionIds`, and PATCH …/photos/libraries/{lib} with
   * `policyId`. They answer 409 `confirmation_required`, the last two with the
   * policies in question (`details.policies`, `CompliancePolicy`).
   *
   * The days count from when the photo was first locked in this pool. A copy made
   * later in its place, by a repair or when a connection is emptied, is locked
   * until the same date and not at all after it.
   */
  lock?: { pool: string; days: number; mode: "governance" | "compliance" } | null;
  /**
   * Erasure coding: the photo is cut into k+m shards, each on a connection of its
   * own in this pool, and any k of them give it back. It takes (k+m)/k times its
   * size. `copies` may then be `[]`. Shards cannot be opened in the service's own
   * app. A photo that has shards keeps its k and m when the rule changes.
   */
  erasure?: { pool: string; k: number; m: number } | null;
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
  /** Goes up with each change, of its rules, its name or `isDefault`; also when another policy becomes the default in its place. */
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
  /** Needed when a rule locks with `compliance`: it cannot be undone before its days are over. With PATCH, when `rules` are sent or the policy becomes the default. */
  acceptCompliance?: boolean;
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
  /** Where its shards would go, by index; null where nothing can take one. */
  shards?: (string | null)[];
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
  /** It has its copies; the one that is to be locked at its provider is not yet. */
  | "lock_wanted"
  /** It is to be cut into shards, or lacks one. */
  | "shards_wanted"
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

/** One pass over the copies (`scr_…`). GET …/storage/scrubs: the last 50, newest first. */
export interface ScrubRun {
  id: string;
  /** full: what each provider says of each copy; sample: 0.5% of them, with every byte read. No file over 4 GB is read, in either. */
  kind: "full" | "sample";
  /** scheduled: weekly and daily; asked: by a person; reconnected: a connection got its access back. */
  reason: "scheduled" | "asked" | "reconnected";
  /** Only this connection's copies; null: all. */
  connectionId: string | null;
  startedAt: string;
  finishedAt: string | null;
  checked: number;
  ok: number;
  missing: number;
  /** Copies that are no longer the photo. */
  mismatch: number;
  /** Copies whose provider did not answer. */
  errors: number;
  /** Of those missing or damaged, how many the photo has again. */
  repaired: number;
}

/** POST …/storage/scrubs */
export interface ScrubInput {
  connectionId?: string;
  /** Read every byte, not only what the provider says of it. Not of files over 4 GB. */
  read?: boolean;
}

/** GET …/storage/scrubs/{scr} */
export interface ScrubRunDetail extends ScrubRun {
  /** Up to 1,000, of photos in the libraries this person is in. */
  findings: { assetId: string; connectionId: string; state: "missing" | "damaged"; repairedAt: string | null }[];
}

/** Moving copies to where they belong now (`rbl_…`). GET …/storage/rebalances: the last 50, newest first. */
export interface Rebalance {
  id: string;
  /** asked: by a person; high_water: a connection was over 90% full, and is taken down to 80%. */
  reason: "asked" | "high_water";
  /** Only copies a rule puts in this pool; null: all. */
  poolId: string | null;
  /** The connection copies are moved off; null when they are spread. */
  connectionId: string | null;
  state: "running" | "done" | "canceled";
  /** Copies found to move so far, and how many of them have. */
  planned: number;
  moved: number;
  bytes: number;
  startedAt: string;
  finishedAt: string | null;
}

/** On a connection that is being emptied. */
export interface DrainProgress {
  startedAt: string;
  /** Set once it holds no photo any more: it can be removed. */
  finishedAt: string | null;
  /** Copies when it began, and now. */
  copies: number;
  left: number;
  /** Photos on it that cannot be moved for now, by why. */
  waiting: Record<string, number>;
}
