# Epic: pixelroll-home-agent (PXG)

**Some of the best storage and compute people own is at home: a NAS, a PC with a GPU, a disk full of RAW files. This epic is a small outbound-only agent the user runs at home that makes those reachable without opening a port: SFTP, SMB and local folders as storage connections, a proxy to a local Immich ML server, and ffmpeg for videos over the 100 MB processing limit. The design idea follows the dial-home pattern: the agent holds one outbound connection with a per-agent token and heartbeat, and the Workers send it work.**

Self-hosters with a NAS or a home PC. When it ships, 3-2-1 with one copy at home, faces from their own GPU, and real thumbnails for long videos all work.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Built; see `IMPLEMENTATION-STATUS.md` |
| Cluster | **PXG** (PXG0–PXG3) |
| Owner(s) | `apps/agent` (the agent binary, in Go) · `apps/storage-hub-worker` (agent adapter, AgentSession DO) · `apps/photos-worker` (the model at home, jobs for videos) · `apps/api-edge` (the agent's own routes) |
| Builds on | `cirrus baseline-vN` and the adapter interface (PXH), AI routing (PXI) and large-video routing (PXU) |
| Changes | Adds the home agent area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) Outbound only; no inbound ports. (2) One token per agent, revocable from the console. (3) The agent is user-run software, not platform infrastructure (no containers on our side). |
| Gate | PXG1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXG0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXG1 — Agent and pairing | see implementation plan | an agent on a test machine pairs, heartbeats, and shows its version in the console |
| PXG2 — Home storage | see implementation plan | a NAS folder connected through the agent passes the adapter conformance suite and holds a policy copy |
| PXG3 — ML proxy and transcode | see implementation plan | faces work with an Immich ML server reached only through the agent |
