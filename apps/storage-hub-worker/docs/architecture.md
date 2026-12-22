# storage-hub-worker: architecture

- `src/router.ts`: `/health` and `GET /v1/organizations/{org}/storage/health` (control shard ping; connection and replica counts arrive with PX3). Callers: api-edge (sets the actor; membership checked, non-members get 404) and photos-worker (`x-internal-actor`). Anything else is refused.
- The storage adapters are `@saas/storage-adapters` (`packages/storage-adapters`): one contract, one adapter per provider, and the conformance suite they all pass. `src/custody.ts` builds one from a credential minted for the call.

Bindings per environment: `DB_CONTROL` (D1), `MEMBERSHIP_WORKER`, `INTEGRATIONS_WORKER` (services). Rendered from `wrangler.template.jsonc` at deploy time. Data goes through `@saas/photos-db`; raw D1 calls are a lint error.
