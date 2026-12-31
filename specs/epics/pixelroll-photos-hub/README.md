# Epic: pixelroll-photos-hub (PX)

**Today, people who want to own their photos have two choices. They can trust one cloud with the only copy, or run and back up their own Immich server. PixelRoll makes a third choice real: connect the storage you already have (your own R2 or S3, several Google Drive accounts, Dropbox, OneDrive, WebDAV, later a NAS), and a placement engine keeps every photo in the right number of verified copies across those services. Everything shows in one timeline, in PixelRoll's own web app and API. People who prefer the official Immich app add it as an add-on: from PixelRoll, they create a *virtual Immich server* with its own URL, and the app talks to it unchanged, with no machine to run. The design idea that makes this possible: the platform stores no files, only an index of assets and their copies. Every copy lives in the user's storage, is checked against that provider's own checksum, and is placed by a capacity-aware rendezvous hash. Immich compatibility is a gateway on top of that core, not the core itself.**

This is the grand epic. It holds the design of record for the whole product, the Phase 0 spike, and the walking skeleton: one tenant and one library, two copies on two providers, a timeline, and a first virtual Immich server that the official app signs in to. Ten follow-on epics carry each feature area to full breadth; the read order below lists them. AI features, large uploads, the home agent and imports are all designed here and built in their own epics.

It is for people who already pay for, or have free space on, several storage services and want one photo library across them, without a server at home. It is also for self-hosters who want Immich's app without running Immich, and an open-source community that can run its own instance on its own Cloudflare account.

## Status
| Field | Value |
|-------|-------|
| Status | In progress |
| Cluster | **PX** (PX0–PX4) |
| Owner(s) | `apps/photos-worker` (native photos API, asset pipeline, change feed) · `apps/storage-hub-worker` (adapters, file index, transfers, PoolLedger) · `apps/immich-gateway-worker` (the add-on: virtual Immich servers) · `packages/contracts` + `packages/sdk` (the wire) · `apps/web-console-next` (the surface) |
| Builds on | `cirrus baseline-vN` (the version is filled in from the bootstrapped repo's tag). It extends identity, membership, projects, config, integrations (connections and custody), notifications and webhooks. Billing is left unused. |
| Changes | Adds two bounded-context Workers and the gateway Worker, their D1 schemas, a Vectorize index family, Queues, Workflows and Durable Objects. The baseline's existing contexts are reused, not changed, except for integration manifests and console pages. |
| Decisions locked | (1) AGPL-3.0, no billing. (2) A Workers-native platform with its own API; no containers. Immich compatibility is an add-on: virtual Immich servers created from PixelRoll, served by a gateway that translates onto the native API. (3) The platform stores no files, only the index. (4) The index is on D1 and vectors are on Vectorize (cirrus adaptation of the research's Postgres + pgvector). (5) Placement is capacity-aware weighted rendezvous via a PoolLedger Durable Object. (6) Every AI feature is an integration; nothing is built in. (7) One Immich app major is pinned and conformance-tested in CI. |
| Gate | PX1 is invisible (spike findings, no product surface). PX2 is invisible (index and tenancy). PX3 is the first user-visible change. PX4 is the first virtual Immich server: created from the console, and the official app working end to end. |
| Shipped as | |

## Read order
1. `design.md`: the resources, the routes, the surfaces, the cirrus adaptation, and what is out of scope
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md`: what actually shipped, kept apart from intent
5. Background: `docs/research/storage-hub-and-photos-research.md` and `docs/product/features.md`
6. Follow-on epics, each with its own doc set:
   - [`pixelroll-storage-hub`](../pixelroll-storage-hub/) (PXH): adapters, connection management, file index, transfers
   - [`pixelroll-placement`](../pixelroll-placement/) (PXP): policies, PoolLedger, strategies, scrub, repair, drain, Object Lock, erasure coding, encryption
   - [`pixelroll-photos-api`](../pixelroll-photos-api/) (PXA): the native photos API, change feed and asset pipeline
   - [`pixelroll-console`](../pixelroll-console/) (PXC): connections, pools, health, libraries, policies, and the photos web app
   - [`pixelroll-redesign`](../pixelroll-redesign/) (PXD): the look, the landing page, sign-up and first steps, and home
   - [`pixelroll-large-uploads`](../pixelroll-large-uploads/) (PXU): direct, chunked and RUFH uploads, and the side door
   - [`pixelroll-ai-integrations`](../pixelroll-ai-integrations/) (PXI): capability routing, providers, vectors per model, re-index
   - [`pixelroll-import`](../pixelroll-import/) (PXM): Immich server, Takeout, Google Photos Picker, adopting folders
   - [`pixelroll-immich-server`](../pixelroll-immich-server/) (PXK): the add-on: virtual Immich servers, the full Immich surface over the native API, sync, conformance, upgrades
   - [`pixelroll-home-agent`](../pixelroll-home-agent/) (PXG): SFTP/SMB/NAS, ML proxy, ffmpeg
   - [`pixelroll-open-source`](../pixelroll-open-source/) (PXO): AGPL notices, attribution of ported files, contributing, self-host guide
   - [`pixelroll-mobile-app`](../pixelroll-mobile-app/) (PXN): the Android app, and the look of both phone apps
   - [`pixelroll-iphone-app`](../pixelroll-iphone-app/) (PXJ): the iPhone app
   - [`pixelroll-editing`](../pixelroll-editing/) (PXE): editing on both phones and the website, with originals that can always be had back
   - [`pixelroll-on-the-phone`](../pixelroll-on-the-phone/) (PXF): cleanup, trips, search and people, worked out on the phone
   - [`pixelroll-assistants`](../pixelroll-assistants/) (PXV): Siri and Gemini

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PX0: the spec | This doc set, the ten follow-on epic doc sets, the research and the feature inventory | Merged, and pushed with `orun spec push` |
| PX1: the spike | Phase 0: a two-week spike on stage. Upload, thumbnail and timeline for one tenant, two copies (R2 + Drive), one scrub pass, and the official app's login and sync recorded against a stub virtual server | `docs/spikes/phase-0.md` answers every spike question with numbers. Each question is resolved or carried into the risks |
| PX2: the index | D1 schemas for both new Workers, tenant→shard routing, the Vectorize binding scheme, and Worker skeletons behind the edge | Migrations are applied on stage and prod, and `GET /v1/organizations/{org}/photos/health` answers through the edge on both |
| PX3: first library | One library and one pool. S3/R2 and Drive connections, the native assets and timeline API, upload from our web app, two copies placed by rendezvous via PoolLedger, a timeline, and one scrub | On stage, a photo uploaded in the web app appears in the timeline with "2 of 2 copies", and a scrub reports both copies verified |
| PX4: the first virtual Immich server | Create a virtual Immich server from the console; its hostname, the gateway Worker, sign-in, server info and features, upload, and timeline sync for the pinned app major. The conformance lane is in CI | On stage, an owner creates a virtual server, the pinned Immich app signs in to its URL, backs up a photo, and shows it; Immich's e2e subset for those endpoints is green in CI |
