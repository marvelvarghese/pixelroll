# storage-hub-worker: architecture

- `src/router.ts`: `/health` (internal liveness) and `/v1/organizations/{org}/storage/health`.

Callers are api-edge (sets `x-actor-subject-id`) and photos-worker (sets `x-internal-actor`). Requests with neither are refused.
