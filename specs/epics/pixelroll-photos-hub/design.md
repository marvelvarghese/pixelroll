# pixelroll-photos-hub: design

This is the design of record for PixelRoll. Follow-on epics refine their own areas and refer back to the section numbers here.

Worker and package names from the cirrus baseline (`api-edge`, `identity`, `membership`, `projects`, `config`, `integrations`, `notifications`, `webhooks`, `web-console-next`, `packages/contracts`, `packages/sdk`) follow the baseline's documented layout. The PX0 PR confirms each against the bootstrapped repository and corrects this file where they differ.

## 0. Architecture

```
 Photos web, CLI, SDK (ours)     Console (web-console-next)      Immich mobile app
          \                          /                              │
           └──── api-edge (cirrus) ──┘                  <server>.<domain> (one per virtual server)
                 │ auth, rate limits                                 │
                 │                                   immich-gateway-worker  ← the add-on
                 │                                   Immich REST → native API, sessions, sync
      ┌──────────┴───────────┐◄──────────── service bindings ─────────┘
 photos-worker          storage-hub-worker ── PoolLedger DO (one per pool)
 native photos API         adapters · file index · transfers
 change feed · asset WF    circuit breaker + token bucket per connection
      │                         │
 D1 index shards · KV caches · Vectorize (one index per model/dim)
 Queues (jobs) · Workflows (asset pipeline, scrub, repair, drain, re-index)
 Images binding · Media Transformations binding · Cache API
      │
 User's storage: their R2 / S3 / B2 / MinIO · Drive · Dropbox · OneDrive · WebDAV · (home agent)
   originals + .photos/ derived files live here, and nowhere else
```

The baseline contexts that are reused:
- **identity:** users, sessions, OAuth. It is also the OIDC provider for the Immich app's "Login with OAuth" on a virtual server.
- **membership:** workspace members and roles.
- **projects:** the photos tenant is a project in the workspace; one tenant per project.
- **config:** per-tenant settings.
- **integrations:** connection manifests, OAuth custody and credential minting. Storage and AI providers become manifests here.
- **notifications:** health alerts, such as "reconnect Google Drive" or "last copy at risk".
- **webhooks:** asset and health events.

**billing** is not used (D1, no billing). Its routes stay as the baseline ships them, and the console hides the billing page behind a config flag.

## 1. The resources

All ids are text with a prefix and a ULID body. Every row carries `tenant_id` (the project), and every query is scoped by it. Timestamps are integer epoch milliseconds (D1/SQLite).

### 1.1 Tenancy and libraries (photos-worker, control shard)
```
tenant          id ten_…   org_id, project_id, shard_id, created_at
library         id lib_…   tenant_id, name, policy_id, home_connection_id, ai_optin (json), created_at
library_member  (library_id, user_id) role: owner|editor|viewer
```

### 1.2 Assets and copies (photos-worker, index shard)
```
asset           id ast_…   tenant_id, library_id, owner_id, checksum_sha1 (unique per library),
                           kind: image|video|raw|live, mime, size_bytes, taken_at, tz, width, height,
                           duration_ms, exif (json), geo_lat, geo_lon, favourite, archived,
                           trashed_at, visibility, replica_state: ok|under|last_copy|lost,
                           pipeline_state, created_at, updated_at
derivative      id drv_…   asset_id, kind: thumb|preview|video_preview|ocr_text|caption, model_id?, ...
replica         id rep_…   asset_id | derivative_id, connection_id, path, provider_checksum,
                           checksum_kind: md5|content_hash|quickxor|etag|sha256, size_bytes,
                           class: guaranteed|extra,
                           state: pending|ok|suspect|missing|draining|trashed, locked_until?,
                           shard_index? (erasure), encrypted (bool), verified_at, created_at
album           id alb_…   tenant_id, owner_id, name, description, cover_asset_id, shared, ...
album_asset     (album_id, asset_id, added_by, added_at)
shared_link     id shl_…   tenant_id, kind: album|individual, key_hash, expires_at, allow_upload, ...
partner         (tenant_id, sharer_id, shared_with_id, in_timeline)
tag / asset_tag, stack / stack_asset, memory, person (id per_…), face (id fac_…, model_id, bbox, vector_id)
change          id chg_…   tenant_id, library_id, entity, entity_id, op, at   -- the native change feed
device_cursor   (tenant_id, user_id, device_id, cursor, acked_at)
```

### 1.2a Virtual Immich servers (immich-gateway-worker, control shard)
An add-on resource. Each row is one virtual Immich server: a hostname, the libraries it exposes and the members who can sign in. It holds no photos. The immich-server epic (PXK) owns the full schema; the minimum for PX4 is:
```
immich_server   id ims_…   tenant_id, name, slug, hostname (unique), state: active|paused|deleted,
                           app_major_pinned, created_by, created_at
immich_server_library (server_id, library_id)
immich_session  id iss_…   server_id, user_id, token_hash, device_id, last_seen_at
```

### 1.3 Storage hub (storage-hub-worker, control shard)
```
connection      id con_…   tenant_id, provider (manifest id), integration_ref (custody id in integrations),
                           label, root_path, mode: rw|ro|append|import, role: primary|backup|spare,
                           cap_bytes, priority 1..9,
                           failure_domain {provider, account, location}, tier: hot|warm|cold,
                           health_score, breaker: closed|open|half_open, quota_used, quota_total,
                           quota_read_at, state: active|paused|draining|removed, created_at
pool            id pol_…   tenant_id, name, strategy: rendezvous|priority_fill|balance|two_choices|latency
pool_member     (pool_id, connection_id)
policy          id plc_…   tenant_id, name, version, rules (json; see §1.4), created_at
file_entry      id fil_…   connection_id, path, size, provider_checksum, mtime, seen_at   -- file index
transfer        id trf_…   kind: upload|copy|move|repair|rebalance|drain|scrub, priority, asset_id?,
                           from_connection_id?, to_connection_id?, state, attempts, error, ...
reservation     (inside PoolLedger DO storage, not D1): id rsv_…, connection_id, bytes, expires_at
```

### 1.4 Policy rules (the canonical JSON; the console edits the same thing)
```json
{ "rules": [
  { "match": { "kind": "thumbnail" },
    "copies": [ { "pool": "pol_own", "count": 1 }, { "pool": "pol_google", "count": 1 } ] },
  { "match": { "favourite": true },
    "copies": [ { "pool": "pol_own", "count": 1 }, { "pool": "pol_google", "count": 1 } ],
    "lock": { "pool": "pol_own", "days": 365 }, "spread": "provider" },
  { "match": { "any": true },
    "copies": [ { "pool": "pol_google", "count": 1 }, { "pool": "pol_own", "count": 1 } ],
    "spread": "provider",
    "erasure": null, "encrypt": false }
] }
```
Rules are ordered and the first match wins. `match` keys are `kind`, `mime`, `size_gt`, `size_lt`, `age_gt_days`, `album`, `owner`, `favourite` and `any`. `spread` is `account`, `provider` or `location`. `erasure` is `{k, m}`. The default policy for a new library comes from **connection roles** (decided in risks PX-F):
- **primary:** holds the library's main copy. The first connection added is primary, and a library always has at least one.
- **backup:** keeps a guaranteed copy of every asset. When an owner adds a connection, the console asks whether to use it as a backup. Each backup adds one guaranteed copy, spread across failure domains where possible.
- **spare:** holds no guaranteed copy. It is used for spill and, when the library opts in, for distributed storage.

So a library with one primary keeps one copy; adding a backup makes it two. Owners can still write explicit rules (above), which override the role-based default. Rules and roles never go below one guaranteed copy.

**Distributed storage (beta, opt-in per library).** After the guaranteed copies are placed, `replica.class: extra` copies are written to every connection with free space below the low-water mark (default 80%). When PoolLedger needs space for a guaranteed copy or a new upload and a connection is short, it evicts extra copies on that connection, permanently (provider trash still counts toward quota). Guaranteed copies (`replica.class: guaranteed`) are never evicted, and no asset ever drops below one verified copy. The placement epic (PXP6) owns the details; the research is in `docs/research/distributed-storage-beta.md`.

### 1.5 The cirrus adaptation: D1 and Vectorize instead of Postgres and pgvector
The research assumed one Supabase Postgres with RLS and pgvector. Cirrus is Cloudflare only, so:
- **The control shard** is one D1 database, bound as `DB_CONTROL`. It holds tenants, libraries, connections, pools, policies and transfers.
- **Index shards** are a fixed set of D1 databases bound statically (`DB_IDX_00` … `DB_IDX_nn`, starting with 4). They hold assets, replicas, derivatives, albums, faces, sync checkpoints and the file index. Each tenant is assigned to one shard at creation (`tenant.shard_id`), so one tenant's index lives in one database and cross-table queries stay local. When a shard nears the D1 per-database size limit, new tenants go to the next shard. A tenant that outgrows one shard is the PX-B risk. Adding shards is a binding change plus a migration run, with no data move.
- **Tenancy** is enforced in code, because D1 has no RLS. Every query goes through a repository layer that takes `tenant_id` from the authenticated context, never from the request body. A lint rule and a test lane check that no raw query leaves the layer.
- **Vectors** go to Vectorize: one index per (model id, dimension), for example `vec-clip-vit-b32-512` or `vec-embeddinggemma2-768`. Each vector's id is `<asset_id>:<model>`, with metadata `{tenant_id, library_id, kind}`, and every query filters on `tenant_id`. A model switch creates a new index; the old one is dropped once the re-index completes (§AI epic). Vectorize's per-index and per-account limits are tracked as risk PX-C.
- **KV** holds virtual-server hostname→`immich_server` lookups, the server-features cache and short-lived signed-URL caches.
- **Durable Objects** hold PoolLedger (one per pool), UploadSession (one per chunked upload) and a ConnectionGovernor (one per connection: token bucket, breaker, latency moving average).
- **Queues** carry job fan-out: pipeline, AI, transfer and scrub. **Workflows** run the multi-step jobs: the asset pipeline, scrub, repair, drain, rebalance, re-index and import.
- Everything stays rebuildable from the user's storage by rescanning. That is the "store no files" promise.

## 2. The API

There are three surfaces. The native API is the product; the Immich surface is an add-on that translates onto it.

### 2.1 Native photos surface (photos-worker), through api-edge, in the baseline `{ data, meta }` envelope
`/v1/organizations/{org}/photos/...`: assets, timeline buckets, albums, sharing, search, trash, downloads, jobs and the change feed (`changes`, `changes:ack`). Our web app, CLI and SDK use it, and so does the Immich gateway. The photos-api epic (PXA) owns the full surface. PX3 lands assets, upload and timeline.

### 2.2 Platform surface (storage-hub-worker and photos-worker), through api-edge, in the baseline `{ data, meta }` envelope
```
GET    /v1/organizations/{org}/photos/health
POST   /v1/organizations/{org}/photos/tenants                 create tenant (project → index shard)
GET    /v1/organizations/{org}/photos/tenants/{ten}
POST   /v1/organizations/{org}/photos/tenants/{ten}/libraries
PATCH  /v1/organizations/{org}/photos/libraries/{lib}         policy, home connection, AI opt-in
GET    /v1/organizations/{org}/storage/connections            list with health and quota
POST   /v1/organizations/{org}/storage/connections            {provider, integration_ref, root_path, mode, cap, priority, failure_domain, tier}
PATCH  /v1/organizations/{org}/storage/connections/{con}
POST   /v1/organizations/{org}/storage/connections/{con}/drain
DELETE /v1/organizations/{org}/storage/connections/{con}      refused (409 not_drained) unless drained
GET|POST|PATCH /v1/organizations/{org}/storage/pools[/{pol}]
GET|POST|PATCH /v1/organizations/{org}/storage/policies[/{plc}]
POST   /v1/organizations/{org}/storage/policies/{plc}:dry-run  where would these assets go
GET    /v1/organizations/{org}/storage/health                 under-replicated, last-copy, scrub results
GET    /v1/organizations/{org}/storage/transfers?state=…
POST   /v1/organizations/{org}/storage/uploads                start a direct or chunked upload (large-uploads epic)
GET|POST /v1/organizations/{org}/immich-servers               list, create a virtual Immich server
GET|PATCH|DELETE /v1/organizations/{org}/immich-servers/{ims}  libraries, members; delete removes no photos
POST   /v1/organizations/{org}/immich-servers/{ims}:pause|:resume
```
Authorization is a workspace member with the role the baseline's membership gives: `owner` or `admin` for connections, pools and policies, and `member` to read health. Error codes are `not_drained`, `quota_exceeded`, `connection_tripped`, `policy_invalid`, `under_replicated` and `hostname_taken`.

### 2.3 Immich-compatible surface (immich-gateway-worker), on each virtual server's hostname
A workspace owner creates a virtual Immich server from the console (`POST /v1/organizations/{org}/immich-servers`). It gets `https://<slug>.<domain>` and serves `/api/...`: the path set of the pinned Immich major, generated from Immich's OpenAPI spec at that tag into `packages/contracts/immich/`. Request and response shapes are Immich's, because the official app reads them. Each request resolves the hostname to a server, authenticates the Immich session token or API key (`x-api-key`) issued for that server, calls the native API through a service binding scoped to the server's libraries, and maps the response. OAuth goes through identity's OIDC. The gateway never reads index shards directly.

The groups and the milestone each lands in:
- **PX4:**
  - `server`: about, features, config, ping, version
  - `auth`: login, logout, validateToken
  - `oauth`: authorize, callback, link
  - `users/me`
  - `assets`: POST upload, bulk-upload-check, GET by id, thumbnail, original, PUT, DELETE
  - `timeline`: buckets, bucket
  - `sync`: the endpoints the pinned major calls, recorded in PX1, fed by the native change feed
- **The immich-server epic (PXK):** albums, shared-links, partners, tags, stacks, memories, map, search (metadata), trash, download, activities, people and faces (behind the AI flags), jobs status, and libraries (Immich "libraries" as read-only views of the server's libraries). Also several servers per workspace, custom domains, pause and delete.

Error codes follow Immich's (`{ message, error, statusCode }`). A paused server answers 503. A 413 for an oversized body carries a `x-pixelroll-upload-hint` header pointing to the side door (large-uploads epic).

## 3. The console
- **Storage → Connections.** A list with provider icon, role (primary, backup or spare), health score, quota bar against cap, breaker state, and drain/remove. "Add connection" goes through the integrations manifests and ends by asking for the role: "Use as backup? Every photo gets a copy here."
- **Storage → Pools.** Members, strategy and fill levels.
- **Storage → Health.** Under-replicated and last-copy counts, scrub history and the repair queue.
- **Photos → Libraries.** The policy editor (a form over §1.4), home library, members, AI opt-in, and the "Distributed storage (beta)" switch.
- **Apps → Immich servers.** Create a virtual Immich server: name and slug, which libraries it exposes, who can sign in. Each server shows its URL, a QR code, steps for the app, connected devices, and pause and delete. A workspace can have several.
- **Integrations.** The baseline page; it gains storage and AI manifests.
- **Photos web app.** Timeline, albums, search and sharing, on PixelRoll's own native API. The console epic covers it.

The walking skeleton (PX3) needs only Connections (S3/R2 and Drive), one Pool, the default Library and a minimal timeline page. PX4 adds a minimal Apps → Immich servers page with one server.

## 4. Events, secrets, and integrations
- **Audit events:**
  - `storage.connection.created|updated|tripped|restored|drained|removed`
  - `storage.policy.updated`
  - `photos.asset.created|trashed|deleted`
  - `photos.replica.lost|repaired`
  - `photos.tenant.created`
  - `immich.server.created|paused|resumed|deleted`
- **Webhooks:** `asset.created`, `asset.under_replicated` and `connection.health_changed`.
- **Notifications:** "reconnect <connection>", "assets down to their last copy", "pool above high-water mark" and "scrub found mismatches".
- **Secrets:**
  - Provider OAuth tokens and keys live only in integrations custody. Workers mint short-lived credentials per call and never store them in D1 or KV.
  - Presigned URLs are minted per request.
  - Immich session tokens are stored hashed.
- **Integration manifests (new):**
  - storage: `s3-compatible`, `google-drive`, `dropbox`, `onedrive`, `webdav`, `immich-server` (import);
  - AI (`ai` capability): `workers-ai`, `immich-ml`, `openai-compatible`, plus the capability added to the existing AI manifests if cirrus ships them.
- **Cloudflare bindings added to the baseline:** service bindings from immich-gateway-worker to photos-worker and storage-hub-worker, a wildcard route and Cloudflare for SaaS custom hostnames for virtual servers, D1 (control + index shards), Vectorize, Queues, Workflows, Durable Objects (PoolLedger, UploadSession, ConnectionGovernor), Images and Media Transformations. All are on Workers Paid; none needs another cloud.

## 5. Out of scope
- **Storing user files on platform storage.** Not even thumbnails at rest; the edge cache is a cache.
- **Billing and metering** (D1).
- **Containers.** The home agent is user-run (home-agent epic).
- **iCloud Drive, Amazon Photos and Proton Drive.**
- **A native app of our own.** A fork of the AGPL Flutter app is a fallback, decided in the immich-server epic, not planned work.
- **Immich's shapes in the core.** The native API never takes Immich's request or response shapes; only the gateway does.
- **Built-in AI models.** Every model is a user-connected integration (ai-integrations epic).
- **Postgres or Supabase.** Cirrus does not include them. Revisit only if risk PX-B (D1 size) cannot be mitigated by sharding.
