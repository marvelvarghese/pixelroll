# storage-hub-worker

Cloudflare Worker for storage connections, pools, placement and transfers (design §0, §1.3, §2.2).

Not publicly routable: reached through `api-edge` under `/v1/organizations/{org}/storage/…`, and from photos-worker over a service binding.

## Depends on

- **cloudflare-d1**: the photos control shard (`DB_CONTROL`).
- **membership-worker**: org membership.

## Depended on by

- **api-edge**: the public entry point.
- **photos-worker**: placement and replica state.
