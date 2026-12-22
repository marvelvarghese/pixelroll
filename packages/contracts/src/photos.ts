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
  rootPath: string;
  mode: ConnectionMode;
  role: ConnectionRole;
  capBytes: number | null;
  priority: number;
  tier: ConnectionTier;
  healthScore: number;
  breaker: BreakerState;
  quotaUsed: number | null;
  quotaTotal: number | null;
  state: ConnectionState;
  createdAt: string;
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
  | "tenant_not_found";
