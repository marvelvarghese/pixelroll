# Epic: pixelroll-import (PXM)

**Nobody starts with an empty library. This epic brings photos in from where they already are: an existing Immich server (assets, albums, favourites, people where possible), Google Takeout ZIPs with their JSON sidecars, the Google Photos Picker API, and folders already sitting on a connected service. The design idea is that every import is a Workflow that writes assets into the index and lets the placement engine decide where copies go, so imports obey the library's policy like any upload.**

People moving from Immich, Google Photos or a folder of files. When it ships, they can bring a library over without re-uploading from their phones.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXM** (PXM0–PXM3) |
| Owner(s) | `apps/photos-worker` (import Workflows) · `apps/storage-hub-worker` (file index adoption) · `apps/integrations` (`immich-server` manifest) |
| Builds on | `cirrus baseline-vN` and the asset pipeline (PXA), placement (PXP) and the file index (PXH) |
| Changes | Adds the import and migration area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) Imports are Workflows with visible progress and resumable checkpoints. (2) Imported assets obey the library's policy. (3) Adopting a folder indexes files in place; nothing moves unless the policy needs more copies. |
| Gate | PXM1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXM0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXM1 — Adopt existing folders | see implementation plan | adopting a 10k-photo Drive folder makes them appear in the timeline without moving the originals |
| PXM2 — Immich server import | see implementation plan | importing a sample Immich library reproduces its albums and favourites, and every asset reaches its policy's copy count |
| PXM3 — Google Takeout and Picker | see implementation plan | a Takeout export of a test account imports with correct dates and album membership |
