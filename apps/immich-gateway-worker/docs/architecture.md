# immich-gateway-worker: architecture

- `src/servers.ts`: the platform routes. A workspace has up to 20 servers; its owners and admins make and change them (libraries, people, name, pause, resume, delete), and anyone else sees only the ones they may sign in to.
- `src/server-access.ts`: who may use a server: everyone in the workspace, or the people chosen for it. Asked at sign-in and on every request.
- `src/member-ended.ts`: membership-worker says that someone left the workspace, or is about to be let in again. Their devices, app passwords, keys and places on servers go, so that nothing of it comes back by itself.
- `src/immich/native.ts`: calls to the native API, as the signed-in person, with `x-photos-libraries` naming the server's libraries. photos-worker leaves everything else out of the answer (`LIBRARY_SCOPE` in `packages/photos-db`), so no handler here has to filter.
- `src/immich/surface.ts`: finds the server, then the operation in the pinned API. `packages/contracts/src/immich-operations.ts` (written by `tooling/immich/operations.mjs`) says what each needs, and `signedIn` in `groups.ts` asks it for all of them: a session, an admin, or an API key with the permission.
- `src/immich/auth.ts`, `sessions.ts`, `keys.ts`: devices and API keys. Tokens and keys are kept as hashes, belong to one server, and are looked up again on every request.
- `src/immich/sync.ts`: sync. A device has one place in the change feed of photos, and one in each library's feed of people and of faces.
- `src/immich/users.ts` has the server's users; `people.ts` the people in photos, whom models find (ai-integrations). What the server says it can do (`/server/features`) comes from what is built and from the models connected to its libraries.
- The map is off until `MAP_LIGHT_STYLE_URL` or `MAP_DARK_STYLE_URL` names a map style (https): the app would otherwise ask Immich's own tile service.
- `src/immich/versions.ts`: the pinned release, and what an app of another major is told. `ALSO_APP_MAJORS` (for example `5`) lets one in once it has been tried.
- `src/immich/resumable.ts`: Immich's resumable uploads (`/api/uploads`), which are the IETF draft with Immich's description of the file. It translates; photos-worker does the work.
- `src/events.ts`: the audit trail (`immich.server.*`, `immich.session.*`, `immich.api_key.*`).
- A server is reached at `PUBLIC_GATEWAY_URL/s/<slug>` until the product has a domain (`SERVERS_DOMAIN`, then `<slug>.<domain>`), or at a hostname of its owner's.
- `src/hostnames.ts`: those hostnames, through Cloudflare for SaaS. Off until `IMMICH_HOSTNAMES_ZONE_ID`, `_TOKEN` and `_TARGET` are all set; the self-host guide says how.

Data goes through `@saas/photos-db`; raw D1 calls are a lint error.
