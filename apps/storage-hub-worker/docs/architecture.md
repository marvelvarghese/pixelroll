# storage-hub-worker: architecture

- `src/router.ts`: `/health` and `GET /v1/organizations/{org}/storage/health` (control shard ping; connection and replica counts arrive with PX3). Callers: api-edge (sets the actor; membership checked, non-members get 404) and photos-worker (`x-internal-actor`). Anything else is refused.
- `src/adapters/`: the storage adapters from the PX1 spike, kept for PX-12: S3-compatible (SigV4), Google Drive, the two-copy write and first-replica read (`copies.ts`), and scrub (`scrub.ts`).

Bindings per environment: `DB_CONTROL` (D1), `MEMBERSHIP_WORKER`, `INTEGRATIONS_WORKER` (services). Rendered from `wrangler.template.jsonc` at deploy time. Data goes through `@saas/photos-db`; raw D1 calls are a lint error.
