// storage-hub-worker bindings (design §0, §1.3). The spike carries none beyond
// its environment; PX2 adds the control shard, PX3 the PoolLedger Durable Object.
export interface Env {
  ENVIRONMENT: string;
}
