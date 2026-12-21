# pixelroll-home-agent — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXG0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-home-agent` shows them

## PXG1 — Agent and pairing
The agent binary for Linux, macOS and Windows; pairing by code; heartbeat; auto-update channel; console page.

**Tasks**
- PXG-1 — Agent binary and release pipeline
- PXG-2 — Pairing, heartbeat and AgentSession DO
- PXG-3 — Agents console page

**Done when**
- an agent on a test machine pairs, heartbeats, and shows its version in the console
- revoking it closes its channel within a minute

## PXG2 — Home storage
Local folders, SMB and SFTP exposed as storage connections through the agent; passes the adapter conformance suite.

**Tasks**
- PXG-4 — Local folder and SMB/SFTP backends
- PXG-5 — Agent adapter on storage-hub

**Done when**
- a NAS folder connected through the agent passes the adapter conformance suite and holds a policy copy

## PXG3 — ML proxy and transcode
Proxy to a local Immich ML server; ffmpeg transcodes and thumbnails for videos over 100 MB.

**Tasks**
- PXG-6 — ML proxy
- PXG-7 — ffmpeg transcode task

**Done when**
- faces work with an Immich ML server reached only through the agent
- a 2 GB video gets a thumbnail and a preview transcode through the agent

## Sequencing note
PXG1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
