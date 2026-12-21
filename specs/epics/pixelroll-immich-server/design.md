# pixelroll-immich-server: design

This refines the grand design (`../pixelroll-photos-hub/design.md`, §2.3 and §3). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
In the control shard (`DB_CONTROL`), owned by `immich-gateway-worker`:
```
immich_server         id ims_…   tenant_id, name, slug, hostname (unique), custom_hostname?,
                                 state: active|paused|deleted, app_major_pinned,
                                 oauth_enabled, created_by, created_at, updated_at
immich_server_library (server_id, library_id, as_default)        -- which libraries the app sees
immich_server_member  (server_id, user_id, role: admin|user)      -- who can sign in
immich_session        id iss_…   server_id, user_id, token_hash, device_id, device_type, last_seen_at
immich_api_key        id iak_…   server_id, user_id, key_hash, name, permissions (json), created_at
```
Sync checkpoints (`immich_sync_checkpoint`: server_id, user_id, device_id, type, ack) live in the tenant's index shard. They are written only through the native API's change-feed endpoints.

Deleting a virtual server deletes these rows and its hostname, and nothing else. Assets, albums, replicas and libraries are core resources and are not touched.

## 2. The API
**Platform surface** (baseline `{ data, meta }` envelope, through api-edge):
```
GET|POST        /v1/organizations/{org}/immich-servers
GET|PATCH       /v1/organizations/{org}/immich-servers/{ims}         name, libraries, members, custom hostname
POST            /v1/organizations/{org}/immich-servers/{ims}:pause
POST            /v1/organizations/{org}/immich-servers/{ims}:resume
DELETE          /v1/organizations/{org}/immich-servers/{ims}
GET             /v1/organizations/{org}/immich-servers/{ims}/sessions  revoke with DELETE …/sessions/{iss}
```
`owner` or `admin` manages servers. Error codes are `hostname_taken`, `library_not_in_workspace` and `server_paused`.

**Immich surface** on the server's hostname (`https://<slug>.<domain>/api/...`, or its custom hostname): the path set of the pinned Immich major, generated from Immich's OpenAPI spec at that tag into `packages/contracts/immich/`. Request and response shapes are Immich's. Each handler:
1. resolves the hostname to an `immich_server` (KV, then D1), and answers `503` with Immich's error shape if the server is paused;
2. authenticates the Immich session token or `x-api-key` against that server's sessions and keys;
3. calls the native photos API (PXA) through a service binding, scoped to the server's libraries and the signed-in user;
4. maps the native response to Immich's shape.

The mapping lives in one module per Immich group (`src/immich/<group>.ts`). Immich ids are the native ids (`ast_…`, `alb_…`) presented as Immich expects, with a reversible UUID encoding if the pinned major requires UUIDs (PX1 checks this).

## 3. The console
**Apps → Immich servers** (`web-console-next`):
- a list with name, URL, state, libraries, members and connected devices;
- a "Create Immich server" flow: name and slug, pick libraries, pick members, and an optional custom domain;
- a detail page with the URL, a QR code, steps for the app, the supported app version, sessions with revoke, and pause, resume and delete.

## 4. Events, secrets, and integrations
- **Audit events:** `immich.server.created|updated|paused|resumed|deleted`, `immich.session.created|revoked`.
- **Webhooks:** none new. Asset events come from the core.
- **Secrets:** session tokens and API keys are stored hashed. Custom domains use Cloudflare for SaaS custom hostnames on the platform zone.
- **OAuth:** "Login with OAuth" in the app goes through identity's OIDC, with the app's `app.immich:///oauth-callback` redirect allowed per server.
- **CI:** the upstream e2e suite at the pinned tag runs against a stage virtual server. Results are published as an artifact and summarised in the release notes.

## 5. Out of scope
- Immich's web app. PixelRoll's own photos web app (PXC) runs on the native API.
- Maintaining a fork of the mobile app. A fork is a fallback, decided by risk PXK-B.
- Running a real Immich server. The import epic (PXM) can copy from one.
