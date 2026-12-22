# storage-hub-worker

Cloudflare Worker for storage connections, pools, placement and transfers (design §0, §1.3, §2.2).

Not publicly routable: reached through `api-edge` under `/v1/organizations/{org}/storage/…`, and from photos-worker over a service binding.

## Depends on

Nothing yet. PX2 adds the control shard; PX3 the PoolLedger Durable Object.

## Depended on by

- **api-edge**: the public entry point.
- **photos-worker**: placement and replica state.
