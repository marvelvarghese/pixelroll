# photos-worker

Cloudflare Worker for PixelRoll's native photos API, the asset pipeline and the change feed (design §0, §2.1).

Not publicly routable: reached only through `api-edge` service bindings, under `/v1/organizations/{org}/photos/…`.

## Depends on

- **media** (package): what a file says about itself.
- **places** (package): the nearest town to a photo.
- **db** (package) and the platform database (`PLATFORM_DB`): events for webhooks. Without it nothing else fails.
- **storage-hub-worker**: storage connections and placement, over a service binding.
- **cloudflare-d1**: the photos index shards (`DB_IDX_00` …), published in the `WIRING_CLOUDFLARE_D1` wiring.
- **membership-worker**: org membership.
- **integrations-worker**: custody of connected AI models' keys, over a service binding.
- **policy-worker**: deploy order only; its pre-deploy places the binding targets on a fresh account.

## Depended on by

- **api-edge**: the public entry point.
