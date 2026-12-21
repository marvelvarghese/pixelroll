# pixelroll-storage-hub — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXH0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-storage-hub` shows them

## PXH1 — Adapter contract and S3 at full breadth
The adapter interface in `packages/storage-adapters`, a shared conformance test suite every adapter must pass (against MinIO in CI and a real R2 bucket on stage), and the S3-compatible adapter with presets and multipart.

**Tasks**
- PXH-1 — Adapter interface and conformance suite
- PXH-2 — S3-compatible adapter with presets and multipart
- PXH-3 — S3 presets: R2, AWS, B2, Wasabi, MinIO, GCS interop

**Done when**
- the adapter conformance suite runs in CI and the S3 adapter passes it against MinIO
- an R2 and a B2 connection on stage pass `:probe` with quota from cap and checksum kind reported

## PXH2 — Drive, Dropbox, OneDrive, WebDAV
OAuth manifests and adapters for the four launch providers, each passing the conformance suite; quota and checksum read from each API.

**Tasks**
- PXH-4 — Google Drive adapter (drive.file and broad scope)
- PXH-5 — Dropbox adapter
- PXH-6 — OneDrive adapter (personal and business)
- PXH-7 — WebDAV adapter (Nextcloud, Synology, Koofr presets)

**Done when**
- each of the four adapters passes the conformance suite on stage with a test account
- the Connections list shows real quota for Drive, Dropbox and OneDrive

## PXH3 — Governor, health and management
ConnectionGovernor DO: token bucket, parallel-transfer cap, AIMD, circuit breaker with back-off probes, latency moving average, health score. Connection management routes: re-auth, pause, cap, priority, failure domain, tier, limits per user/pool.

**Tasks**
- PXH-8 — ConnectionGovernor DO (bucket, AIMD, breaker)
- PXH-9 — Health score and probes
- PXH-10 — Connection management routes and limits

**Done when**
- a fault-injection test (forced 429s) halves the connection's rate and recovers it
- revoking a Drive token trips the breaker, raises a 'reconnect' notification, and reads fall back to another copy
- a 51st connection for one user is refused with the configured limit

## PXH4 — File index and transfers
The file index (`file_entry`) with incremental listing per provider (change tokens / delta where the API has them), and the transfer engine: copy, move and verify between any two connections with the priority order uploads > repair > rebalance/scrub.

**Tasks**
- PXH-11 — File index with delta listing
- PXH-12 — Transfer engine with priorities and verify

**Done when**
- listing a 50k-file Drive connection completes and later deltas update it in under a minute
- a copy between Dropbox and OneDrive verifies the destination checksum before reporting done

## PXH5 — Second-wave providers
Box, pCloud and Azure Blob adapters and manifests, each passing the conformance suite.

**Tasks**
- PXH-13 — Box adapter
- PXH-14 — pCloud adapter
- PXH-15 — Azure Blob adapter

**Done when**
- each adapter passes the conformance suite on stage

## Sequencing note
PXH1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
