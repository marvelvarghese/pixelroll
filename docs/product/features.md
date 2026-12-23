# PixelRoll: functionality and feature set

*Your camera roll, in every cloud you own — with a virtual Immich server when you want one.*

PixelRoll is an open-source (AGPL-3.0) photos service that spreads every photo across the storage people already have, keeps each copy verified, and shows everything in one timeline. It runs on Cloudflare Workers with its own native API, web app and CLI. Immich compatibility is an add-on: from PixelRoll, a person creates a virtual Immich server, gets a URL, and points the official Immich mobile app at it. To the app it is a self-hosted Immich server with no machine to run. A workspace can create several, each exposing chosen libraries to chosen people, and pause or delete them without touching a photo.

The source research is in [`docs/research/storage-hub-and-photos-research.md`](../research/storage-hub-and-photos-research.md). This file is the product's feature inventory. Every feature here maps to an epic and milestone in [`specs/epics/`](../../specs/epics/). The cross-reference is the table at the end.

## Fixed decisions

These were made by the product owner and are not reopened by planning.

| # | Decision |
|---|---|
| D1 | **Open source, no billing.** AGPL-3.0, because the server ports Immich's server code. There is no billing, metering or paid tier in the product. |
| D2 | **Workers-native platform, no containers.** PixelRoll has its own API. Immich compatibility is an add-on: virtual Immich servers created from PixelRoll, served by a gateway that translates Immich's REST API onto the native API, so the official Immich app works against them. |
| D3 | **The platform stores no files.** Files live only in the user's connected storage. The platform keeps only the index: metadata, albums, sharing and vectors. |
| D4 | **Connections and pools.** There can be many connections per provider (for example several Google accounts), pooled into one store, with full connection management. |
| D5 | **Data distribution and backup is the core.** This means placement policies, capacity-aware placement, scrub, repair, drain, trash, Object Lock, erasure coding and encryption. |
| D6 | **All AI features are integrations.** Nothing is built in. A feature turns on only when an AI model connection exists. |
| D7 | **The 100 MB request cap is designed around.** Our clients upload direct or in chunks. The server implements the IETF resumable-upload draft (RUFH). Videos over 100 MB go to the home agent or a GPU job. |
| D8 | **Cirrus baseline (Cloudflare only).** The index lives on D1, search vectors on Vectorize, and job state in Durable Objects, Queues and Workflows. The research assumed Supabase Postgres + pgvector. The adaptation is recorded in the grand epic's design (§1.5) and risks. |

## 1. Photos (native API and asset pipeline)

- **Native photos API.** PixelRoll's own REST API in the baseline envelope: assets (upload, metadata, favourite, archive, trash, restore, delete); timeline buckets; albums and shared albums; shared links; partners; tags; stacks; memories; map markers; search (metadata now, smart search when an AI connection exists); people and faces (once a face model is connected); jobs status; and a change feed for multi-device clients. Our web app, CLI, SDK and add-ons all use it.
- **De-duplication by checksum.** The client sends SHA-1. An asset is one row with many copies (replicas).
- **Asset pipeline as a Workflow per asset.** The steps are metadata, thumbnails, AI tasks if enabled, then done. Each has retries and visible state.
- **Metadata extraction.** A JS EXIF/XMP parser reads a ranged fetch of the file head: JPEG, HEIC, PNG and most RAW tags. A small QuickTime/MP4 atom parser covers video metadata.
- **Thumbnails and previews.** These use the Cloudflare Images binding: HEIC input, and the embedded preview JPEG for RAW. Derived files are written into `.photos/` in the user's own storage and cached at the edge (Cache API).
- **Video frames and short previews.** These use the Media Transformations binding for inputs under 100 MB. Larger or HEVC clips play as originals with range requests, or are processed by the home agent or a GPU job.
- **Streaming reads.** Range requests through the Worker, or a redirect to a provider's short-lived signed link where one exists.
- **Feature flags reported to the app.** Smart search, people and OCR show only when a model backs them.

## 2. Storage hub (connections, adapters, file index, transfers)

- **Connection manifests.** These declare the provider, auth method (OAuth or key), modes (read-write, read-only, append-only, import), capabilities (quota API, checksum kind, Object Lock, presign, upload sessions) and limits.
- **Launch adapters:**
  - S3-compatible: the user's own R2, AWS S3, Backblaze B2, Wasabi, Storj, iDrive e2, Hetzner, Scaleway, MinIO, Garage, Ceph, and GCS in its S3-interop mode.
  - Google Drive (personal and Workspace).
  - Dropbox.
  - OneDrive (personal and Business).
  - WebDAV (Nextcloud, ownCloud, Synology, QNAP, Koofr…).
  - Immich server (import).
- **Second-wave adapters:** the home agent (SFTP, SMB, local disks, NAS), Box, pCloud and Azure Blob.
- **Import-only sources:** the Google Photos Picker API and Google Takeout ZIPs.
- **Not possible (documented):** iCloud Drive, Amazon Photos and Proton Drive. None has a public API a server can use.
- **The adapter interface:** `list`, `stat`, `read(range)`, `write`, `delete`, `quota`, `checksum`, `presign?`, `uploadSession?`.
- **Connection fields:** mode, cap, priority (1–9), failure domain (provider, account, location label), tier (hot, warm or cold), and health score.
- **Connection management:** add, rename, re-authenticate, pause, set the cap, set the priority, drain and remove. Per-instance limits default to 50 connections per user and 20 per pool, and are raisable.
- **File index.** Every object we know of on every connection, with its provider checksum. A library can be rebuilt by rescanning.
- **Transfers.** Copy, move and verify between connections. There is a token bucket and a parallel-transfer cap per connection (AIMD on 429 and 503), and a priority order: uploads, then repair, then rebalance and scrub.
- **Health.** A circuit breaker per connection, probes with back-off, and a health score built from success rate, latency, token validity and the last scrub.
- **Home library.** Any writable connection can hold the folder pattern (`Photos/{yyyy}/{MM}/…`).

## 3. Pools and placement (the core)

- **The model:** connection → pool → policy → library.
- **Pools.** A named group of connections treated as one store, with a placement strategy.
- **Placement policies per library.** An ordered rule list. Rules match by kind (original, thumbnail, raw, video), size, age, album, user and favourite. Each rule gives copy counts per pool and spread rules (account, provider or location), plus optional lock, erasure and encryption settings.
- **Placement steps.** Filter (writable, breaker closed, below the 90% high-water mark, outside existing copies' failure domains), then rank, then reserve, then spill.
- **Strategies:**
  - weighted rendezvous hashing (default; `w / −ln(h)`);
  - priority fill;
  - balance;
  - two random choices;
  - latency first.
- **PoolLedger Durable Object (one per pool).** Atomically reserves bytes against quota readings that lag. A reservation becomes used on commit and is released on failure.
- **Connection roles.** Each storage service is primary, backup or spare. Adding one asks "Use as backup? Every photo gets a copy here." Each backup keeps a guaranteed copy of every photo; the default policy follows from the roles.
- **Under-replication state.** A visible reason and a repair-queue entry, and a "1 of 2 copies" badge.
- **Scrub.** A weekly provider-checksum comparison (Drive `md5Checksum`, Dropbox `content_hash`, OneDrive `quickXorHash`, S3 ETag or a stored SHA-256). Plus a daily full read of a 0.5% sample, and a rescan after a token is restored. A file over 4 GB is never read again: only its size and its provider's checksum are compared.
- **Repair ordered by risk.** Missing copies first; favourites and originals before thumbnails; then oldest first. Assets down to their last copy jump the queue.
- **Drain before removal.** Copies are rebuilt elsewhere before a connection leaves the index.
- **Rebalance on demand,** or when a connection passes its high-water mark. Each move is copy, verify, delete.
- **Trash retention per service,** before any hard delete.
- **Optional S3/R2 Object Lock** for one copy (ransomware and stolen-token protection).
- **Opt-in erasure coding.** Reed–Solomon k+m, for example 4+2. Shards are placed in distinct failure domains.
- **Opt-in client-side encryption.** The user holds the keys and providers see ciphertext.
- **Unified reads.** The healthiest and fastest copy is used, with a hedged second read at the connection's p95 latency and fallback to further copies.

## 4. AI integrations

- **The Integrations page in the console.** An AI connection is added the way storage is.
- **Features turn on by capability:**
  - smart search: `embed-image` + `embed-text` in one space, or `caption` + `embed-text`;
  - OCR: `ocr`;
  - captions and tags: `caption`;
  - faces and people: `faces`;
  - "ask your photos": `chat` + smart search.
- **Providers:**
  - an Immich ML server, reached by Cloudflare Tunnel with an Access service token, through our home agent, or at a public URL with auth;
  - rented GPUs: RunPod, Vast.ai, Hugging Face Inference Endpoints and Modal;
  - model APIs: Workers AI, OpenAI, Anthropic, OpenRouter, and any OpenAI-compatible endpoint (Ollama, vLLM, LM Studio, LocalAI); Gemini/Vertex, Voyage and Jina later;
  - in-browser CLIP (ONNX Runtime Web).
- **Connect flow probes.** `/ping`, then `/predict` on a bundled test image per task. Only the tasks that answer are enabled.
- **Capability routing per library.** Each task has an ordered list of AI connections with failover. The connections use the same token bucket and circuit breaker as storage.
- **Vectors stored per model id.** A Vectorize index per (model id, dimension). Switching models re-indexes in the background, and search keeps the old model until the new one has full coverage.
- **Results kept with their source.** Captions, tags, OCR text and face clusters record which model made them and when. They can be deleted per model and re-run.
- **Privacy opt-in per library.** The provider is named in the UI. Only thumbnails or previews are sent, never originals. A library can be limited to self-hosted models only.
- **The user's keys and the user's bill.** Jobs are batched through Queues, with a monthly call cap per connection. A library can choose new photos only, or a full backfill.
- **Face clustering** (DBSCAN over the face vectors) runs in a Workflow.

## 5. Large uploads

- **Direct to storage for our clients:** S3/R2 presigned multipart, OneDrive Graph upload sessions, and Drive resumable sessions.
- **Chunked through the Worker where the provider needs our token** (Dropbox, WebDAV, home agent). Chunks are 50 MB, with resume state in a Durable Object.
- **IETF resumable-upload draft (RUFH) on our server,** matching Immich PR #22385, plus the chunked API proposed in PR #31685.
- **Upstream contribution** to those PRs.
- **Side door for the official app:** a 413 for an oversized body tells the user to turn on the provider's own camera upload. The hub matches the new file by checksum to the asset the app tried to send.
- **Integrity across chunks.** The client's SHA-1 is checked against the provider hash, or a hash computed while streaming, before the asset is committed.
- **Large video processing** via the home agent's ffmpeg (`transcode` task) or a GPU job. Otherwise the video gets an icon thumbnail and original playback.

## 6. Home agent (second wave)

- A small outbound-only agent (no open ports) that the user runs on a home PC or NAS.
- Serves SFTP, SMB, local disks and NAS folders as connections.
- Proxies a local Immich ML server's `/predict`.
- Runs ffmpeg for transcodes and video thumbnails over 100 MB.
- Pairing, health and version reporting appear in the console.

## 7. Import and migration

- **Immich server import:** albums, metadata, favourites and people where possible. Files are copied into the chosen storage under the library's policy.
- **Google Takeout ZIPs:** sidecar JSON metadata is merged.
- **Google Photos Picker API:** session-based picking. The Library API no longer permits a full export.
- **Adopting existing folders:** index the files already on a connection without moving them.

## 8. Web console

- **Connections:** add, re-authenticate, cap, priority, failure domain, tier, health, drain and remove.
- **Pools:** members, strategy, fill levels, and a high-water warning.
- **Health:** under-replicated counts, last-copy assets, the scrub schedule and results, and the repair queue.
- **Libraries:** the policy editor as a form over the same rules, home library, members, and AI opt-in.
- **Integrations:** AI connections, routing per task, re-index progress and call caps.
- **Apps → Immich servers:** create, list, pause and delete virtual Immich servers, each with its URL, QR code and app setup steps.
- **Our photos web app:** timeline, albums, search and sharing, served by the same API.

## 9. Virtual Immich servers (the Immich add-on)

- **Create from PixelRoll.** A workspace owner creates a virtual Immich server: a name, a hostname (`https://<slug>.<domain>`, or a custom domain), the libraries it exposes, and the members who can sign in. A workspace can have several.
- **Pause, resume and delete.** A paused server tells the app it is offline. Deleting one removes its URL and sessions, never a photo.
- **Sign-in from the official app.** Email and password, plus "Login with OAuth" through the baseline's identity, using the app's `app.immich:///oauth-callback` redirect.
- **The Immich REST surface,** translated onto the native API by a gateway Worker: server info, features and config; auth and API keys; users and partners; assets; timeline; albums; shared links; tags; stacks; memories; map; search; people and faces when a model is connected; jobs status; and the sync endpoints of the pinned app major.
- Pin one Immich app major, recorded in the repo, and plan an upgrade for each Immich major.
- Run Immich's e2e API tests against a stage virtual server in CI.
- Feature flags so that unbuilt features show as off in the app.
- A conformance report published per release.

## 10. Open-source readiness

- An AGPL-3.0 `LICENSE`, and a notice that network users can get the source.
- Attribution for every file ported from Immich: a header naming the upstream path and commit, plus a `NOTICE` listing.
- The project does not call itself Immich. "Immich" is a FUTO Holdings trademark and is used only descriptively ("works with the Immich app").
- `CONTRIBUTING.md`, a code of conduct, and a security policy.
- A self-host guide: deploy your own instance on your own Cloudflare account (Workers Paid).

## Future scope

- **Distributed storage.** An opt-in mode per library: extra copies fill free space on every connected service and are deleted when space is needed. Guaranteed copies are never touched, and every photo always keeps at least one verified copy. Designed in the placement design §6 and researched in `docs/research/distributed-storage-beta.md`; not planned.

## Out of scope

- Storing user files on platform storage (D3).
- Billing, metering and paid plans (D1).
- Containers and VMs for the server (D2). The home agent is user-run software, not platform infrastructure.
- iCloud Drive, Amazon Photos and Proton Drive (no server API).
- A native mobile app of our own. We use the official Immich app; a fork is a fallback only (see risks).

## Feature → epic map

| Area | Epic (cluster) |
|---|---|
| Spec, Phase 0 spike, walking skeleton | `pixelroll-photos-hub` (PX): the grand epic |
| 1 Photos API and asset pipeline | `pixelroll-photos-api` (PXA) |
| 2 Storage hub | `pixelroll-storage-hub` (PXH) |
| 3 Pools and placement | `pixelroll-placement` (PXP) |
| 4 AI integrations | `pixelroll-ai-integrations` (PXI) |
| 5 Large uploads | `pixelroll-large-uploads` (PXU) |
| 6 Home agent | `pixelroll-home-agent` (PXG) |
| 7 Import and migration | `pixelroll-import` (PXM) |
| 8 Web console | `pixelroll-console` (PXC) |
| 9 Virtual Immich servers | `pixelroll-immich-server` (PXK) |
| 10 Open-source readiness | `pixelroll-open-source` (PXO) |
