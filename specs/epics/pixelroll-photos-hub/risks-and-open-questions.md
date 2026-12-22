# pixelroll-photos-hub: risks and open questions

Each entry is a letter, a title, and a state:
- **RISK:** open, with a mitigation.
- **RESOLVED:** decided; the entry says what and why.
- **ACCEPTED:** a cost we carry knowingly.
- **SETTLED:** decided for now; revisit on a stated cadence.

Facts marked "not verified" come from the research's own caveats and must be checked before they are relied on.

## PX-A: Index on D1 instead of Postgres + pgvector (RESOLVED)
**Question.** The research proposed Supabase Postgres with RLS and pgvector. Cirrus is Cloudflare only: D1 + KV.

**Options.**
1. Add Supabase (moves to the lumen baseline).
2. D1 for the index and Vectorize for vectors.

**Decision.** Option 2. The product owner chose cirrus. It keeps the self-host story to one Cloudflare account and no second vendor.

**Costs.**
- No RLS, so tenancy is enforced in a repository layer with a lint rule and a cross-tenant test lane (design §1.5).
- No joins between vectors and rows, so search does a Vectorize query filtered by tenant, then a D1 lookup.
- Per-database size limits drive sharding (PX-B).

## PX-B: D1 per-database size limit (RESOLVED for the asset table by PX1; the file index is still to measure)
D1 caps the size of each database; 10 GB per database on Workers Paid is from general knowledge and not verified. A large tenant (hundreds of thousands of assets, plus replicas, the file index and faces) could approach it.

**Mitigation.**
- Fixed index shards with tenant→shard assignment (design §1.5).
- PX1 measures bytes per asset, including replicas and the file index, and sets the shard fill threshold.
- If one tenant can exceed a shard, split by library (library→shard) before considering anything else.
- The file index (`file_entry`) is the largest table, and can move to its own shard family.

The account-level limit on the number of D1 databases is also not verified; check it in PX1.

**PX1 measured (PX-7).** 200k synthetic assets in one shard on stage: 520 bytes per asset including the timeline and checksum indexes (103.9 MB). At D1's 10 GB that is about 19M assets per shard, far above one tenant's library. **Shard fill threshold: 8 GB** (new tenants go to the next shard). Replicas, derivatives and `file_entry` rows add to this per asset and are measured when PX-9 lands their tables; the library→shard split stays the fallback.

## PX-C: Vectorize limits: one index per model and dimension (RISK, mitigated)
Each embedding model needs its own Vectorize index, because vectors from different models or dimensions cannot be compared. Per-account index counts, vectors per index, metadata-filter cardinality and query latency with a `tenant_id` filter are not verified.

**Mitigation.**
- Use a small allow-list of supported models per instance, not arbitrary models per tenant.
- Index names are keyed by model and dimension, shared across tenants with a metadata filter.
- PX1 measures filtered queries at 200k vectors.
- A model switch creates a new index and drops the old one only after re-index coverage reaches 100%.

**PX1 status (PX-7): still RISK, not measured.** The workspace's Cloudflare connection cannot read or create Vectorize indexes (HTTP 403 in photos-worker's pre-deploy), so the index was never created. The load and query routes and the ensure tool are in place; the measurement runs once the connection grants Vectorize read and edit.

## PX-D: No face model on Workers AI (ACCEPTED, unchanged by PX1)
Faces and people turn on only when a user connects an Immich ML server (home, tunnel, agent or rented GPU) or another face-capable endpoint. Until then the app shows People as empty or off. This is consistent with decision D6 (AI is integrations only). The cost is that users with no hardware and no GPU account get no faces.

## PX-E: Media Transformations input cap of 100 MB (ACCEPTED, with fallback; unchanged by PX1: the binding deploys and is bound on stage and prod)
Video thumbnails and previews come from Media Transformations only for inputs under 100 MB, ideally H.264 MP4. Larger or HEVC videos are handled by the home agent's ffmpeg or a GPU job (home-agent and large-uploads epics). With neither connected, the video gets an icon thumbnail and plays as its original by range request.

## PX-F: Default placement policy for a new library (RESOLVED)
**Question.** One copy, two copies on different providers, or 3-2-1 once a NAS is connected?

**Decision (product owner, 2026-12-21).** Make it configurable through connection roles (design §1.4). The first connection is primary. When an owner adds another, they choose whether it is a backup; every backup keeps a guaranteed copy of every photo. Explicit rules can still override, but never below one guaranteed copy. The owner also proposed **distributed storage**: extra copies that fill free space on every connection and are evicted when space is needed, keeping the guaranteed copies. On 2026-12-21 the owner moved it to **future scope**. Its design is kept in the placement design §6 and its research in `docs/research/distributed-storage-beta.md`; no milestone plans it.

**Why.** Owners understand "this service is my backup" more easily than copy counts, and it keeps the decision with them.

## PX-G: Official app API churn and the sync API (RISK, mitigated)
Immich shipped majors in Oct 2025, 2026 and Dec 2026. The app's sync endpoints change with each major.

**Mitigation.**
- Pin one app major (recorded in `packages/contracts/immich/PINNED.md`).
- Generate types from Immich's OpenAPI at that tag.
- Run Immich's e2e API tests in CI (the PX4 conformance lane).
- Treat every Immich major as a planned upgrade in the immich-server epic (PXK).
- Keep Immich's shapes out of the core: a major changes only the gateway's mappings, never the native API (design §2.3).
- The server reports its supported version, so older or newer apps get a clear message.

**PX1 finding (PX-6), still RISK, mitigation updated.** Pinned v4.0.1, released the day before the probe. The v4 app builds its timeline from `POST /sync/stream` (20 typed streams, JSON lines, acks) and no longer calls `/timeline/buckets` or `bulk-upload-check`, so the sync stream is the app's critical path, not a PXK extra: PX-20 moves sync ahead of timeline buckets. Ids must be UUIDs on the wire; a lossless ULID↔UUID mapping (`packages/contracts/src/immich-ids.ts`) keeps native ids unchanged. A x.0.1 pin is young: re-check the pin against the latest v4 patch before PX4 lands. Full list: `packages/contracts/immich/USED-ENDPOINTS.md`.

## PX-H: Provider app reviews for restricted scopes (RISK)
Google Drive's broad scopes need restricted-scope verification (a security assessment). Dropbox production approval and Microsoft publisher verification also apply; their review rules were not verified.

**Mitigation.**
- Start Google verification at PX3.
- Offer the narrower `drive.file` scope (app-created files only) for new libraries, and use broad scopes only where adopting existing folders needs them.
- Document "bring your own OAuth client" for self-hosters, who are not subject to our review.

## PX-I: Worker request body limit (RISK, mitigated)
The cap is 100 MB per request on Free and Pro, and the account's plan applies. The research quotes 200 MB on Business, and Enterprise up to 5 GB after the Sep 2026 changelog; the per-plan figures are not verified. The official app's uploads are not chunked as far as we know (not verified; PX1 checks).

**Mitigation.**
- Our clients upload direct or in chunks.
- The server implements RUFH.
- We contribute to Immich PRs #22385 and #31685.
- The 413 side door works through the provider's camera upload.

All of this is in the large-uploads epic (PXU).

## PX-P: Immich compatibility as an add-on, not the core (RESOLVED)
**Question.** The first draft made each tenant a virtual Immich server, with photos-worker speaking Immich's REST API directly.

**Decision.** The product owner chose to make Immich compatibility an add-on. PixelRoll has its own native API (design §2.1). A workspace creates virtual Immich servers from the console (§1.2a, §2.3), each served by `immich-gateway-worker`, which translates onto the native API.

**Why.** Immich majors then change only the gateway. A workspace can run several servers over different libraries, and pause or delete them without touching a photo. PixelRoll's own app and API are free to show copies and placement, which Immich's shapes cannot.

**Costs.** Two surfaces to build instead of one, and Immich concepts with no native equivalent need emulating in the gateway (PXK-C). The sync API is the hardest mapping, so PX1 probes it.

## PX-J: Licence and trademark (RESOLVED)
**Decision.**
- AGPL-3.0, because the server ports Immich's server code (AGPL-3.0), mostly in the gateway and the asset pipeline.
- Every ported file keeps attribution (open-source epic, PXO).
- The product never uses "Immich" in its name or branding. The mark belongs to FUTO Holdings; we use it only descriptively ("works with the Immich app").

This is not legal advice. Have the licence notice and the descriptive use reviewed before the repository is public.

## PX-K: No billing in an Orunbase baseline that ships billing (RESOLVED)
Cirrus includes a billing context. **Decision:** leave it deployed but unused, hidden in the console behind a config flag, and with no metering calls from the new Workers. Removing it from the baseline would diverge from baseline upgrades.

## PX-L: The platform stores no files, but the edge cache does (ACCEPTED)
Thumbnails and previews are cached at the edge with the Cache API. A cache is not storage: entries expire, and a miss refetches from the user's storage. We accept that cached derivatives exist transiently on Cloudflare's edge. The privacy page states this.

## PX-M: Provider terms for pooling free tiers (RISK)
Making extra accounts only to pool free storage may breach some providers' terms; this was not checked. **Mitigation:** the product frames pools as combining accounts people already own, and the docs say so. Read each provider's terms before launch (open-source epic).

## PX-N: Free space is smaller than it looks (ACCEPTED)
A free Google account's 15 GB is shared with Gmail and Photos. Dropbox Basic and OneDrive free are a few GB (2 GB and 5 GB from general knowledge, not checked). Placement always uses the free space the provider reports, and caps apply on top.

## PX-O: Bootstrap and tooling blockers at planning time (RESOLVED)
At planning time, the cloud session could not install the orun CLI or use `gh`, because its GitHub token was invalid. **Resolved** on 2026-12-21: the bootstrap, minting and the PX0 PR ran in a local session on the owner's Mac, where `orun` 2.90.0 and `gh` were signed in. The workspace is `pixelroll` (ws_1VR83ZKC) in the owner's openproduct-3qgmqphg account.

## PX-Q: Product name (RESOLVED)
The plan was drafted as "Skyroll". During bootstrap, `skyroll.app` turned out to serve an existing, unrelated app called Skyroll. **Decision:** the product owner renamed it **PixelRoll** (repo `pixelroll`, epic code PX, domain `pixelroll.app`). At the time of the rename, `pixelroll.app` was unregistered, `pixelroll.com` resolved to an address with no site title, and a few small GitHub repositories used the name. This is not a trademark search; run one before launch (open-source epic, PXO).

## PX-R: The Cache API does nothing on workers.dev (RISK, found in PX1)
The PX-4 bench got no cache hits on stage: cache operations on `*.workers.dev` have no effect, so every thumbnail request re-runs an Images transform and re-reads the original. **Mitigation:** serve the photos surface from the product's own zone (the custom domain, `infra/terraform/cloudflare-domain`, parked until the owner sets it up), and re-run the bench there. Until then, thumbnail cost is one transform per view (measured in `docs/spikes/phase-0.md`), and derived files written to `.photos/` (PX-14) become the cache.

