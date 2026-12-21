# pixelroll-photos-hub: implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, and each pull request is landed with `orun pr land` (or `gh pr merge` once checks are green). A milestone is marked ✅ here when its "done when" list is true, and is recorded in `IMPLEMENTATION-STATUS.md`. Task keys like PX-1 are proposals until minted in Orunbase (`task_create`, with `adoptKey`). Each task's contract file is written when the task starts (`tasks/<KEY>.TaskContract.yaml`), not before.

## PX0: the spec ✅
This doc set, merged to `main` and attached to the epic with `orun spec push`. The PR also carries:
- the research (`docs/research/`);
- the feature inventory (`docs/product/features.md`);
- the ten follow-on epic doc sets under `specs/epics/`.

**Tasks:** PX-1, the spec (`tasks/PX-1.TaskContract.yaml`).

**Done when**
- the five documents of this epic and of each follow-on epic are on `main`;
- `orun spec list --epic pixelroll-photos-hub` shows them;
- `task_get pixelroll-photos-hub` shows the epic with PX0–PX4, and `task_get PX-1` reads `done`.

## PX1: the spike (Phase 0, two weeks)
This is a time-boxed spike on stage, behind a `spike` config flag, in `apps/photos-worker`, `apps/storage-hub-worker` and a throwaway `apps/immich-gateway-worker`. It answers the questions that would change the design. Code may be reused if clean; otherwise it is deleted before PX2.

**Tasks:**
- PX-2: spike workers and bindings. Two Workers behind api-edge, a D1 shard, Images and Media Transformations bindings, and one Workflow.
- PX-3: two-copy write and read. An R2 (S3 API) adapter and a Drive adapter. Upload from a test page writes to both, and the read path picks whichever answers first.
- PX-4: thumbnails and timeline speed. Thumbnails come from Images, are written to `.photos/` on Drive and served through the Cache API. Measure timeline scroll (p50/p95 thumbnail latency, cold and warm).
- PX-5: one scrub pass. Compare Drive `md5Checksum` and the R2 ETag/stored SHA-256 with the index, and inject a corrupted copy to prove detection.
- PX-6: the official app probe. Sign the pinned Immich app in against a stub virtual server (login, server info and features, upload, timeline sync), and record every endpoint it calls, whether uploads are chunked, whether ids must be UUIDs, and how its sync API maps onto a native change feed.
- PX-7: D1 and Vectorize sizing. Load a synthetic 200k-asset tenant into one shard, measure row size and query latency for timeline buckets, and insert and query 200k vectors in one Vectorize index with a tenant filter.

**Done when**
- `docs/spikes/phase-0.md` holds measured numbers for thumbnail latency through the edge cache (Drive and R2), upload throughput, D1 bytes per asset and bucket query time, and Vectorize filtered-query time;
- the list of endpoints and sync calls the pinned app major makes is committed to `packages/contracts/immich/USED-ENDPOINTS.md`, with a note on how each maps onto the native API;
- each open risk (PX-B, -C, -D, -E, -G) is marked RESOLVED, ACCEPTED or still RISK with a new mitigation.

## PX2: the index
These are the production schemas and tenancy for design §1, in two Workers: `apps/photos-worker` and `apps/storage-hub-worker`. It adds migrations for `DB_CONTROL` and `DB_IDX_00…03`, the repository layer with enforced `tenant_id`, the tenant→shard router and Vectorize binding conventions. Nothing is user-visible yet.

**Tasks:**
- PX-8: control-shard schema and migrations (tenant, library, connection, pool, policy, transfer).
- PX-9: index-shard schema and migrations (asset, replica, derivative, album, change, device_cursor, file_entry).
- PX-10: the tenancy repository layer and lint rule, with a test lane proving cross-tenant reads fail.
- PX-11: Worker skeletons behind api-edge, `GET /v1/organizations/{org}/photos/health`, and contracts and SDK types.

**Done when**
- migrations are applied on stage and prod (`orun` deploy log shows them);
- the health route answers through api-edge on stage and prod;
- the tenancy test lane is green in CI and includes a deliberate cross-tenant read that fails.

## PX3: first library (walking skeleton)
This is the first user-visible slice. A workspace owner:
- creates a photos tenant;
- connects their R2 (S3-compatible manifest) and one Google Drive account;
- adds Drive as a backup, so the library keeps two guaranteed copies (`spread: provider`);
- uploads from a minimal timeline page in the console, through the native photos API;
- sees each photo with "2 of 2 copies".

PoolLedger reserves capacity, and placement uses weighted rendezvous. A scheduled scrub verifies copies.

**Tasks:**
- PX-12: S3-compatible and Google Drive manifests and adapters (production versions of the spike's).
- PX-13: the PoolLedger Durable Object, rendezvous placement, spill and under-replication, and the role-based default (primary and backup; design §1.4).
- PX-14: the asset pipeline Workflow: EXIF, thumbnails and previews via Images, derived files to `.photos/`, and replica commit.
- PX-15: the scrub Workflow (weekly checksum compare, daily 0.5% sample read) and health counts.
- PX-16: native photos API for assets, upload and timeline (design §2.1), and console pages: Connections (add/list) and the minimal Library and Timeline view.

**Done when**
- on stage, a photo uploaded from the console appears in the timeline with "2 of 2 copies", one copy on R2 and one on Drive;
- deleting the Drive copy by hand makes the next scrub report it missing, and repair restores it;
- on prod, the same flow works for a test workspace;
- no file bytes are stored in any platform D1, KV or R2 binding (an assertion test checks the bindings list).

## PX4: the first virtual Immich server
The Immich add-on, end to end. A workspace owner creates a virtual Immich server from the console, and it gets its own hostname. `immich-gateway-worker` serves the Immich endpoints the pinned major needs to sign in, back up and show the timeline (design §2.3 PX4 groups), translating each onto the native API through service bindings. The conformance lane runs Immich's e2e API tests for those endpoints in CI. One server per workspace, exposing all libraries to all members; the immich-server epic (PXK) adds the rest.

**Tasks:**
- PX-17: the `immich_server` resource, its platform routes, and a minimal Apps → Immich servers console page (create, URL, QR code, app steps).
- PX-18: virtual-server hostnames (KV map, wildcard route, TLS on the chosen domain) and the gateway Worker with service bindings to the core.
- PX-19: Immich auth, server and users/me endpoints, plus OAuth through identity's OIDC.
- PX-20: Immich assets upload, bulk-upload-check and timeline buckets, plus the sync endpoints from `USED-ENDPOINTS.md` over the native change feed.
- PX-21: the conformance lane: Immich e2e API tests at the pinned tag, run against a stage virtual server, with a required check for the PX4 subset.

**Done when**
- on stage, an owner creates a virtual Immich server from the console and gets its URL;
- the pinned Immich app version signs in to that URL with email and password, and with OAuth;
- it backs up a photo, which appears with two copies in the console;
- the app's timeline shows photos uploaded from the console;
- the conformance check for the PX4 subset is green and required on `main`;
- deleting the virtual server leaves every photo in PixelRoll's own timeline.

## Sequencing note
- PX1 comes first because its answers can change §1.5 (shard size, Vectorize limits) and §2.1 (which sync endpoints).
- PX2 needs the spike's sizing.
- PX3 needs PX2's schemas. Its adapters and PoolLedger become the base of the storage-hub (PXH) and placement (PXP) epics, which can start in parallel once PX3 lands.
- PX4 needs PX3's asset pipeline and native API. The photos-api (PXA) and immich-server (PXK) epics continue from it.
- After PX4, the follow-on epics run in this order:
  - **Phase 1:** PXH, PXP and PXC in parallel.
  - **Phase 2:** PXA, PXU, PXI and PXM. PXK follows PXA group by group.
  - **Phase 3:** PXG and the opt-in placement features (erasure, encryption).
  - **Throughout:** PXK's conformance and upgrade work, and PXO. PXO's licence and attribution milestone must land before the repository is made public.
- The Google Drive adapter needs Google OAuth verification for restricted scopes before it can serve users outside test accounts (risk PX-H). Start that application at PX3.
