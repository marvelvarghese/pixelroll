# Epic: pixelroll-photos-api (PXA)

**PixelRoll's photos platform needs its own API: the one our web app, CLI and SDK use, and the one every add-on builds on. This epic carries photos-worker from the walking skeleton to the full native surface: assets and their copies, albums, sharing, partners, tags, stacks, memories, map, metadata search, trash, downloads, a change feed for multi-device clients, and a per-asset Workflow pipeline (EXIF, Images thumbnails, Media Transformations for short video, AI tasks when enabled). The design idea: the core API is PixelRoll's, in the baseline's `{ data, meta }` envelope, and shaped around what PixelRoll does best (copies, placement, health). Immich compatibility is a separate gateway that translates onto this API (immich-server epic, PXK). Immich's data model and server code are a reference and a source of ported logic, not the shape of our API.**

It is for everyone using PixelRoll's web app, CLI or SDK, and for add-ons such as the virtual Immich server. When it ships, everything a photos app needs is in the native API, so the gateway only translates and never adds behaviour of its own.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design. Section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXA** (PXA0–PXA5) |
| Owner(s) | `apps/photos-worker` (native REST surface, change feed, pipeline Workflows) · `packages/contracts` + `packages/sdk` (the wire) · `packages/media` (EXIF/XMP and QuickTime parsers) |
| Builds on | `cirrus baseline-vN` and PX3's native assets, timeline and asset pipeline |
| Changes | Adds the photos API and asset pipeline described in `design.md`. Baseline contexts are reused, not changed. |
| Decisions locked | (1) The native API uses the baseline envelope and our own shapes, and is the only way into the photos index. (2) Ported files keep their upstream path and commit in a header (open-source epic PXO). (3) One Workflow per asset; steps are idempotent and resumable. (4) Every native group exposes what the Immich gateway needs, so the gateway holds no photo state. |
| Gate | PXA1 lands first. Each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md`: the resource, the routes, the surfaces, and what is out of scope
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md`: what actually shipped, kept apart from intent

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXA0: the spec | This doc set (landed with the grand epic's PX0) | Merged, and pushed with `orun spec push` |
| PXA1: pipeline at full breadth | EXIF/XMP, video metadata, thumbnails and previews for HEIC, RAW and video, and live photos | A corpus of 200 sample files (JPEG, HEIC, DNG, CR3, MP4, MOV, live photo) all produce metadata and thumbnails on stage |
| PXA2: albums, sharing and partners | Albums, shared albums with roles, shared links with public pages, partners and activities | In PixelRoll's web app, a user shares an album, a second user sees it and comments, and a shared link opens without login and honours expiry |
| PXA3: library features | Tags, stacks, memories, map and places, metadata search, trash, archive, download and folder view | The native API test suite covers every group, and the SDK exposes each one |
| PXA4: change feed and multi-device | A per-device change feed with checkpoints and acks | Two browser sessions and the CLI stay consistent through edits, deletes and album changes in an e2e test |
| PXA5: what the new pages need | A timeline by kind, from either end, with a picture for each month | The website shows Years and Months and filters by videos without reading every photo |
