# pixelroll-large-uploads — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXU0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-large-uploads` shows them

## PXU1 — Direct uploads
Presigned S3/R2 multipart, OneDrive upload sessions, Drive resumable sessions from the web app and CLI; integrity check; commit and placement.

**Tasks**
- PXU-1 — Upload session API and client
- PXU-2 — S3/R2 presigned multipart
- PXU-3 — OneDrive and Drive sessions

**Done when**
- a 2 GB video uploads from the web app to an R2 connection without passing through the Worker body
- a 1 GB upload to OneDrive and to Drive completes and verifies

## PXU2 — Chunked through the Worker
UploadSession DO, 50 MB chunks for Dropbox, WebDAV and the home agent, resume after interruption.

**Tasks**
- PXU-4 — UploadSession DO and resume
- PXU-5 — Dropbox and WebDAV chunked paths

**Done when**
- killing the browser mid-upload and resuming finishes from the last chunk
- a 1 GB upload to Dropbox and to WebDAV completes and verifies

## PXU3 — RUFH and upstream
The IETF resumable-upload draft on the native API and on each virtual Immich server's hostname, interop-tested with the client from Immich PR #22385; contribute fixes upstream; adopt PR #31685's API if it lands.

**Tasks**
- PXU-6 — RUFH server endpoints
- PXU-7 — Interop test and upstream contribution

**Done when**
- the RUFH interop test from the PR's client passes against stage
- an upstream PR or review comment from the project is linked in IMPLEMENTATION-STATUS

## PXU4 — Side door and large video processing
413 hint, camera-upload matching by checksum, and routing >100 MB videos to the home agent's ffmpeg or a GPU job for thumbnails and transcodes.

**Tasks**
- PXU-8 — 413 hint and camera-upload matching
- PXU-9 — Large video processing routing

**Done when**
- a 300 MB video sent by the official app gets a 413 with the hint, and after the user's OneDrive camera upload copies it, the asset appears once with its placement
- a >100 MB video gets a real thumbnail when a home agent with ffmpeg is connected

## Sequencing note
PXU1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
