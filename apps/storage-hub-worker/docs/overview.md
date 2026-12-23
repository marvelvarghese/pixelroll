# storage-hub-worker

Cloudflare Worker for storage connections, pools, placement and transfers (design §0, §1.3, §2.2).

Not publicly routable: reached through `api-edge` under `/v1/organizations/{org}/storage/…`, and from photos-worker over a service binding.

## Depends on

- **cloudflare-d1**: the photos control shard (`DB_CONTROL`).
- **db-migrate**: deploy order: its tables are made first.
- **membership-worker**: org membership.
- **integrations-worker**: custody of connection credentials.
- **notifications-worker**: reconnect emails.
- **policy-worker**: deploy order only; its pre-deploy places the binding targets on a fresh account.

## Depended on by

- **api-edge**: the public entry point.
- **photos-worker**: placement and replica state.
