// Wire types for the photos and storage surfaces (design §2.1, §2.2), in the
// baseline `{ data, meta }` envelope. The native API is PixelRoll's own; the
// Immich gateway maps onto it and never changes these shapes (design §5).

export interface ProbeResult {
  bound: boolean;
  ok: boolean;
  latencyMs?: number;
  detail?: unknown;
  error?: string;
}

/** GET /v1/organizations/{org}/photos/health */
export interface PhotosHealth {
  service: "photos-worker";
  environment: string;
  status: "ok" | "degraded";
  checks: {
    controlShard: ProbeResult;
    indexShards: ProbeResult[];
    images: ProbeResult;
    media: ProbeResult;
    workflow: ProbeResult;
    storageHub: ProbeResult;
  };
}

/** GET /v1/organizations/{org}/storage/health */
export interface StorageHealth {
  service: "storage-hub-worker";
  environment: string;
  status: "ok" | "degraded";
  controlShard: ProbeResult;
  poolLedger: ProbeResult;
  connections: { total: number; tripped: number };
  replicas: { underReplicated: number; lastCopy: number; lost: number };
  lastScrub: { kind: string; startedAt: string; checked: number; missing: number; mismatch: number; repaired: number } | null;
}

export type ReplicaState = "ok" | "under" | "last_copy" | "lost";
export type AssetKind = "image" | "video" | "raw" | "live";
export type ConnectionRole = "primary" | "backup" | "spare";
export type ConnectionMode = "rw" | "ro" | "append" | "import";
export type ConnectionTier = "hot" | "warm" | "cold";
export type BreakerState = "closed" | "open" | "half_open";
export type ConnectionState = "active" | "paused" | "draining" | "removed";

export interface PhotosTenant {
  id: string;
  orgId: string;
  projectId: string;
  createdAt: string;
}

export interface PhotosLibrary {
  id: string;
  tenantId: string;
  name: string;
  policyId: string | null;
  homeConnectionId: string | null;
  createdAt: string;
}

export interface StorageConnection {
  id: string;
  provider: string;
  label: string;
  /** The connected account, where the provider names one. */
  account: string | null;
  /** `full` also reads files PixelRoll did not create; `app` (or null, for keys) does not. */
  access: string | null;
  rootPath: string;
  mode: ConnectionMode;
  role: ConnectionRole;
  capBytes: number | null;
  priority: number;
  tier: ConnectionTier;
  healthScore: number;
  breaker: BreakerState;
  /** Why it is open: `auth` needs a person to reconnect it; `unavailable` comes back by itself. */
  breakerReason: "auth" | "unavailable" | null;
  latencyMs: number | null;
  checkedAt: string | null;
  /** What it shares a fate with; copies are spread across these. */
  failureDomain: { provider: string | null; location: string | null };
  quotaUsed: number | null;
  quotaTotal: number | null;
  state: ConnectionState;
  createdAt: string;
}

/** GET …/storage/connections/{con} */
export interface StorageConnectionDetail extends StorageConnection {
  /** Copies of photos it holds; it can be removed once there are none. */
  copies: number;
}

/** PATCH …/storage/connections/{con}: only what is to change. */
export interface UpdateConnectionInput {
  label?: string;
  role?: ConnectionRole;
  mode?: ConnectionMode;
  tier?: ConnectionTier;
  /** null for no limit. */
  capBytes?: number | null;
  /** 1 to 9; higher is preferred. */
  priority?: number;
  state?: "active" | "paused";
  failureDomain?: { provider?: string; location?: string | null };
}

export type ProbeKind = "auth" | "quota" | "latency" | "write";

/** One check of a connection, as stored (`prb_…`). */
export interface ConnectionProbe {
  id: string;
  kind: ProbeKind;
  ok: boolean;
  latencyMs: number;
  /** An AdapterErrorCode and what failed, in our words. */
  error: string | null;
  at: string;
}

/** POST …/storage/connections/{con}:probe */
export interface ConnectionProbeReport {
  connection: StorageConnection;
  ok: boolean;
  checksumKind: string;
  quota: {
    usedBytes: number | null;
    totalBytes: number | null;
    /** Who says so: the provider's own quota, or our ledger against the cap. */
    source: "provider" | "cap" | "none";
  };
  probes: ConnectionProbe[];
}

export interface StorageManifestField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface StorageProviderCapabilities {
  checksumKind: string;
  quotaApi: boolean;
  objectLock: boolean;
  presign: boolean;
  uploadSession: boolean;
  delta: boolean;
  maxPartBytes: number | null;
  rateLimitHint: { requestsPerSecond: number; concurrency: number };
}

/** A service that speaks a provider's protocol, with its endpoint filled in. */
export interface StorageProviderPreset {
  id: string;
  label: string;
  /** The provider's address field; `{name}` is filled from `variables` or a field; null when only the owner knows it. */
  endpoint: string | null;
  /** For S3: the signing region. Empty elsewhere. */
  region: string;
  variables: { key: string; label: string; placeholder: string }[];
  notes: string;
}

/** GET …/storage/providers */
export interface StorageProviderManifest {
  id: string;
  displayName: string;
  /** keys: fields typed into the console; oauth: a consent redirect. */
  connect: "keys" | "oauth";
  fields: StorageManifestField[];
  capabilities: StorageProviderCapabilities;
  presets: StorageProviderPreset[];
  /** What an oauth connect can ask for; the first is the default. Empty for keys. */
  access: { id: string; label: string; notes: string }[];
  notes: string;
}

export interface PhotoAsset {
  id: string;
  libraryId: string;
  ownerId: string;
  kind: AssetKind;
  mime: string;
  sizeBytes: number;
  originalName: string | null;
  takenAt: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  favourite: boolean;
  archived: boolean;
  trashedAt: string | null;
  replicaState: ReplicaState;
  /** "2 of 2" */
  copies: { verified: number; wanted: number };
  createdAt: string;
}

export interface TimelineBucket {
  /** YYYY-MM */
  bucket: string;
  count: number;
}

export type PhotosErrorCode =
  | "not_drained"
  | "quota_exceeded"
  | "connection_tripped"
  | "policy_invalid"
  | "under_replicated"
  | "hostname_taken"
  | "tenant_not_found"
  | "scope_insufficient"
  | "credential_in_use"
  | "provider_unavailable"
  | "provider_rate_limited";
