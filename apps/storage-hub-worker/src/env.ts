// storage-hub-worker bindings (design §0, §1.3).
import type { ShardEnv } from "@saas/photos-db";

export interface Env extends ShardEnv {
  /** integrations-worker: storage credential custody (store, mint, revoke). */
  INTEGRATIONS_WORKER?: Fetcher;
  /** PoolLedger Durable Objects: capacity reservations, one per tenant pool. */
  POOL_LEDGER?: DurableObjectNamespace;
  /** ConnectionGovernor Durable Objects: pacing and the breaker, one per connection. */
  CONNECTION_GOVERNOR?: DurableObjectNamespace;
  /** FileIndexer Durable Objects: what is on a connection, one per connection. */
  FILE_INDEXER?: DurableObjectNamespace;
  /** TransferQueue Durable Objects: copies and moves between connections, one per tenant. */
  TRANSFER_QUEUE?: DurableObjectNamespace;
  /** UploadSession Durable Objects: large uploads in progress, one each. */
  UPLOAD_SESSION?: DurableObjectNamespace;
  /** PlacementKeeper Durable Objects: sees to it that every photo has its copies, one per tenant. */
  PLACEMENT_KEEPER?: DurableObjectNamespace;
  /** AgentSession Durable Objects: the channel of each home agent (PXG-2). */
  AGENT_SESSION?: DurableObjectNamespace;
  /** membership-worker: is the actor a member of the org. */
  MEMBERSHIP_WORKER?: Fetcher;
  /** The platform database, for the audit trail only. */
  PLATFORM_DB?: D1Database;
  /** notifications-worker: "reconnect …" emails. */
  NOTIFICATIONS_WORKER?: Fetcher;
  /** Limits on connections (limits.ts); the defaults are 50 per person and 20 per pool. */
  MAX_CONNECTIONS_PER_USER?: string;
  MAX_CONNECTIONS_PER_POOL?: string;
  ENVIRONMENT: string;
}
