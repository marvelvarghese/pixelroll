# pixelroll-import — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXM0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-import` shows them

## PXM1 — Adopt existing folders
Index files already on a connection into a library in place, with metadata and thumbnails, de-duplicated by checksum.

**Tasks**
- PXM-1 — Folder adoption Workflow

**Done when**
- adopting a 10k-photo Drive folder makes them appear in the timeline without moving the originals

## PXM2 — Immich server import
Assets, albums, favourites, archive state, descriptions, and people where the source exposes them; files copied into storage per policy.

**Tasks**
- PXM-2 — immich-server manifest
- PXM-3 — Immich import Workflow

**Done when**
- importing a sample Immich library reproduces its albums and favourites, and every asset reaches its policy's copy count

## PXM3 — Google Takeout and Picker
Takeout ZIPs with sidecar JSON (dates, geo, descriptions, albums); Picker API sessions.

**Tasks**
- PXM-4 — Takeout import
- PXM-5 — Google Photos Picker import

**Done when**
- a Takeout export of a test account imports with correct dates and album membership
- a Picker session imports the selected items

## Sequencing note
PXM1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
