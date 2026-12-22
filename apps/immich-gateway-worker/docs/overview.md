# immich-gateway-worker

The Immich add-on (immich-server design): virtual Immich servers, and (from PX-18) the Immich-compatible surface the official app talks to, translated onto the native photos API.

Platform routes (`/v1/organizations/{org}/immich-servers…`) are reached through `api-edge`.

## Depends on

- **cloudflare-d1**: the photos control shard (`DB_CONTROL`).
- **membership-worker**: org membership.

## Depended on by

- **api-edge**: the platform routes.
