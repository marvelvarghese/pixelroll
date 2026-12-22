// storage-hub-worker bindings (design §0, §1.3).
import type { ShardEnv } from "@saas/photos-db";

export interface Env extends Pick<ShardEnv, "DB_CONTROL"> {
  /** integrations-worker: storage credential custody (store, mint, revoke). */
  INTEGRATIONS_WORKER?: Fetcher;
  /** PoolLedger Durable Objects: capacity reservations, one per tenant pool. */
  POOL_LEDGER?: DurableObjectNamespace;
  /** membership-worker: is the actor a member of the org. */
  MEMBERSHIP_WORKER?: Fetcher;
  ENVIRONMENT: string;
}
