# Epic: pixelroll-storage-hub (PXH)

**People's photos already sit across many storage services, but nothing treats those services as one store. This epic makes every supported service a managed connection: OAuth or key custody in integrations, a typed adapter behind one interface, a health score and breaker, a file index, and a transfer engine that copies and verifies between any two of them. The design idea is that one small adapter interface (`list`, `stat`, `read(range)`, `write`, `delete`, `quota`, `checksum`, plus optional `presign` and `uploadSession`) is all placement, photos and import ever see.**

Anyone connecting storage, including several accounts of one provider. When it ships they can add, re-authenticate, cap, prioritise, pause, drain and remove S3-compatible, Drive, Dropbox, OneDrive and WebDAV connections, and later Box, pCloud and Azure, and see their health and quota in one list.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXH** (PXH0–PXH5) |
| Owner(s) | `apps/storage-hub-worker` (adapters, file index, transfers, ConnectionGovernor DO) · `apps/integrations` (manifests, custody) · `packages/contracts` + `packages/sdk` |
| Builds on | `cirrus baseline-vN` and the integrations context (manifests, OAuth custody, credential minting) and PX3's first two adapters |
| Changes | Adds the storage hub area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) One adapter interface; capabilities declared in the manifest, never sniffed at runtime. (2) Credentials never leave integrations custody; Workers mint per call. (3) Per-connection token bucket with AIMD on 429/503, and a circuit breaker, in a ConnectionGovernor Durable Object. |
| Gate | PXH1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXH0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXH1 — Adapter contract and S3 at full breadth | see implementation plan | the adapter conformance suite runs in CI and the S3 adapter passes it against MinIO |
| PXH2 — Drive, Dropbox, OneDrive, WebDAV | see implementation plan | each of the four adapters passes the conformance suite on stage with a test account |
| PXH3 — Governor, health and management | see implementation plan | a fault-injection test (forced 429s) halves the connection's rate and recovers it |
| PXH4 — File index and transfers | see implementation plan | listing a 50k-file Drive connection completes and later deltas update it in under a minute |
| PXH5 — Second-wave providers | see implementation plan | each adapter passes the conformance suite on stage |
