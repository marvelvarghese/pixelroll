# immich-gateway-worker: architecture

- `src/servers.ts`: list, create (one per workspace for now), read, rename, pause, resume, delete (rows and name only), sessions and revoke.
- A server is reached at `PUBLIC_GATEWAY_URL/s/<slug>` until the product has a domain (then `<slug>.<domain>`).

Data goes through `@saas/photos-db`; raw D1 calls are a lint error.
