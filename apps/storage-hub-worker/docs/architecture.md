# storage-hub-worker: architecture

- `src/router.ts`: `/health` and `GET /v1/organizations/{org}/storage/health` (control shard ping; connection and replica counts arrive with PX3). Callers: api-edge (sets the actor; membership checked, non-members get 404) and photos-worker (`x-internal-actor`). Anything else is refused.
- The storage adapters are `@saas/storage-adapters` (`packages/storage-adapters`): one contract, one adapter per provider, and the conformance suite they all pass. `src/custody.ts` builds one from a credential minted for the call.
- `src/probe.ts`: `POST …/connections/{con}:probe` checks the credential, quota, latency and a write, and stores each result in `storage_connection_probe`.
- `src/governor.ts`, `src/connection-governor.ts`, `src/governed.ts`: the ConnectionGovernor, one Durable Object per connection. Every provider call takes a turn (token bucket, places kept free for interactive work), a 429 halves the rate and success raises it, and a breaker opens when access is lost or the provider is down. The breaker is mirrored to `storage_connection.breaker`, where placement and the console read it. A governor that cannot be reached never stops a call.
- `src/health.ts`, `src/alerts.ts`: a connection's health score, what happens when its breaker opens or closes (the row, the audit trail in the platform database, a reconnect email through notifications-worker), once per change. The governor's alarm checks each connection every six hours, or when an open breaker's next trial is due.
- `src/access.ts`: any member may read storage; only an owner or admin of the workspace may add, change, check or remove a connection.

Bindings per environment: `DB_CONTROL` (D1), `MEMBERSHIP_WORKER`, `INTEGRATIONS_WORKER`, `NOTIFICATIONS_WORKER` (services), `PLATFORM_DB` (D1, audit events only). Rendered from `wrangler.template.jsonc` at deploy time. Data goes through `@saas/photos-db`; raw D1 calls are a lint error.
