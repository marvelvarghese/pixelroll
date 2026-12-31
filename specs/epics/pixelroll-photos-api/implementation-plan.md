# pixelroll-photos-api: implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, and each pull request is landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and is recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`). Each contract file is written when its task starts.

## PXA0: the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`;
- `orun spec list --epic pixelroll-photos-api` shows them.

## PXA1: pipeline at full breadth
EXIF/XMP for JPEG, HEIC, PNG and RAW; QuickTime/MP4 metadata; thumbnails and previews for HEIC and RAW embedded previews; Media Transformations video frames and short previews; live photos; pipeline state reported through the jobs routes.

**Tasks**
- PXA-1: EXIF/XMP parser for images and RAW
- PXA-2: QuickTime/MP4 metadata parser
- PXA-3: thumbnails and previews via Images
- PXA-4: video previews via Media Transformations
- PXA-5: live photos and motion parts

**Done when**
- a corpus of 200 sample files (JPEG, HEIC, DNG, CR3, MP4, MOV, live photo) all produce metadata and thumbnails on stage;
- a video over 100 MB is marked "original playback" with an icon thumbnail, not an error.

## PXA2: albums, sharing and partners
Albums, shared albums with roles, shared links (public pages in PixelRoll's web app, with password, expiry and allow-upload), partner sharing into timelines, and activities (likes, comments).

**Tasks**
- PXA-6: albums and shared albums
- PXA-7: shared links and public share pages
- PXA-8: partners and activities

**Done when**
- in PixelRoll's web app, a user shares an album, and a second user sees it and comments;
- a shared link opens without login and honours expiry.

## PXA3: library features
Tags, stacks, memories ("on this day"), map markers and places, metadata search, favourites, archive, trash with restore, downloads as streamed archives, and folder view.

**Tasks**
- PXA-9: tags and stacks
- PXA-10: memories
- PXA-11: map, places and metadata search
- PXA-12: trash, archive, download and folder view

**Done when**
- the native API test suite covers every group on stage;
- the SDK exposes each group, and the web app uses it.

## PXA4: change feed and multi-device
A change feed per device, with cursors, checkpoints and acks, so every client (our web app, the CLI and the Immich gateway's sync) stays consistent.

**Tasks**
- PXA-13: the change table and feed routes
- PXA-14: multi-device e2e on the native API

**Done when**
- two browser sessions and the CLI stay consistent through edits, deletes and album changes in an e2e test.

## PXA5: what the new pages need
**Tasks**
- PXA-15: A timeline by kind, with a picture for each month

**Done when**
- the website (PXD-15) shows Years and Months and filters by videos without reading every photo;
- an answer without the new parameters is what it was.

## Sequencing note
PXA1 lands first because the later milestones depend on its interfaces. The immich-server epic (PXK) maps each group after it lands here. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
