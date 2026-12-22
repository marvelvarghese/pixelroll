// storage-hub-worker bindings (design §0, §1.3). PX3 adds the PoolLedger
// Durable Object.
export interface Env {
  /** The photos control shard: connections, pools, policies, transfers. */
  DB_CONTROL?: D1Database;
  /** integrations-worker: storage credential custody (store, mint, revoke). */
  INTEGRATIONS_WORKER?: Fetcher;
  /** membership-worker: is the actor a member of the org. */
  MEMBERSHIP_WORKER?: Fetcher;
  ENVIRONMENT: string;
}
