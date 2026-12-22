# immich-gateway-worker

The Immich add-on (immich-server design): virtual Immich servers, and (from PX-18) the Immich-compatible surface the official app talks to, translated onto the native photos API.

Platform routes (`/v1/organizations/{org}/immich-servers…`) are reached only through `api-edge`. The Worker is public on `workers.dev` for the Immich surface (`/s/<slug>/api/…`); on that address the platform routes answer 404 and the `x-actor-*` headers are ignored.

## Depends on

- **cloudflare-d1**: the photos control shard (`DB_CONTROL`).
- **membership-worker**: org membership.
- **photos-worker**, **storage-hub-worker**: the native API the Immich surface translates onto, over service bindings.
- **policy-worker**: deploy order only; its pre-deploy places the binding targets on a fresh account.

## Depended on by

- **api-edge**: the platform routes.
