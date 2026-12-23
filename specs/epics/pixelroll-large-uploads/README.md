# Epic: pixelroll-large-uploads (PXU)

**Cloudflare caps a single request body (100 MB on Free and Pro), so a phone video can fail before our Worker runs. This epic routes bytes around that cap: our clients upload straight to the user's storage where the provider allows it (presigned S3/R2 multipart, Graph upload sessions, Drive resumable sessions), chunk through the Worker where the provider needs our token (Dropbox, WebDAV, home agent) with resume state in a Durable Object, and the server speaks the IETF resumable-upload draft that Immich PRs #22385 and #31685 adopt. The design idea is that the Worker signs and verifies; it carries bytes only when it must, and never more than one chunk at a time.**

Anyone backing up long videos or big RAW files. When it ships, our web app and CLI upload any size; the official app gains it when upstream lands chunking, and until then has a side door.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | In progress |
| Cluster | **PXU** (PXU0–PXU4) |
| Owner(s) | `apps/storage-hub-worker` (upload sessions, UploadSession DO) · `apps/photos-worker` (RUFH endpoints, 413 hint) · `packages/upload-client` (web and CLI client) |
| Builds on | `cirrus baseline-vN` and the storage hub adapters' `presign` and `uploadSession` capabilities (PXH) and the asset pipeline (PXA) |
| Changes | Adds the large uploads area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) Direct-to-storage first; through-Worker chunks only where the provider needs our credential. (2) Up to 50 MB at a time through the Worker, resume state in an UploadSession DO. (3) Integrity: client SHA-1 checked against the provider hash or a streaming hash before commit. |
| Gate | PXU1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `upstream.md` — what to tell other projects; not sent
5. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXU0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXU1 — Direct uploads | see implementation plan | a 2 GB video uploads from the web app to an R2 connection without passing through the Worker body |
| PXU2 — Chunked through the Worker | see implementation plan | killing the browser mid-upload and resuming finishes from the last chunk |
| PXU3 — RUFH and upstream | see implementation plan | the RUFH interop test from the PR's client passes against stage |
| PXU4 — Side door and large video processing | see implementation plan | a 300 MB video sent by the official app gets a 413 with the hint, and after the user's OneDrive camera upload copies it, the asset appears once with its placement |
