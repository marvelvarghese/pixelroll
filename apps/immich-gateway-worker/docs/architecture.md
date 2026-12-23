# immich-gateway-worker: architecture

- `src/servers.ts`: the platform routes. A workspace has up to 20 servers; its owners and admins make and change them (libraries, people, name, pause, resume, delete), and anyone else sees only the ones they may sign in to.
- `src/server-access.ts`: who may use a server: everyone in the workspace, or the people chosen for it. Asked at sign-in and on every request.
- `src/immich/native.ts`: calls to the native API, as the signed-in person, with `x-photos-libraries` naming the server's libraries. photos-worker leaves everything else out of the answer (`LIBRARY_SCOPE` in `packages/photos-db`), so no handler here has to filter.
- A server is reached at `PUBLIC_GATEWAY_URL/s/<slug>` until the product has a domain (then `<slug>.<domain>`).

Data goes through `@saas/photos-db`; raw D1 calls are a lint error.
