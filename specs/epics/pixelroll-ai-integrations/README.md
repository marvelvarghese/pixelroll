# Epic: pixelroll-ai-integrations (PXI)

**Photo AI is useful, but building it in would mean choosing a model, a bill and a privacy stance for every user. This epic makes every AI feature an integration: smart search, OCR, captions and tags, faces and people, and 'ask your photos' turn on only when someone connects a model that can do the tasks they need, per library and with explicit privacy opt-in. The design idea is capability routing: features need tasks (`embed-image`, `embed-text`, `caption`, `ocr`, `faces`, `chat`), connections declare which tasks they can do (probed, not trusted), and each library orders connections per task with failover.**

Users who want search and faces and are willing to connect a model, from a home Immich ML server to Workers AI to an OpenAI-compatible endpoint. When it ships, the app shows each AI feature exactly when a model backs it.

This epic follows the grand epic [`pixelroll-photos-hub`](../pixelroll-photos-hub/) (PX) and refines its design; section numbers like "grand design §1.3" refer to that epic's `design.md`.

## Status
| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **PXI** (PXI0–PXI5) |
| Owner(s) | `apps/photos-worker` (AI jobs, search, faces, re-index Workflows) · `apps/integrations` (AI manifests with the `ai` capability) · Vectorize indexes per model |
| Builds on | `cirrus baseline-vN` and the integrations context, the asset pipeline (PXA), and the ConnectionGovernor pattern (PXH) |
| Changes | Adds the ai integrations area described in `design.md`; baseline contexts are reused, not changed. |
| Decisions locked | (1) No model is built in; features are off until a connection can do their tasks. (2) Vectors are stored per model id in a Vectorize index per (model, dimension); switching models re-indexes in the background. (3) Only thumbnails or previews leave our side, never originals; privacy opt-in per library. |
| Gate | PXI1 lands first; each later milestone is user-visible on stage before prod. |
| Shipped as | |

## Read order
1. `design.md` — the resource, the routes, the surfaces, what is out of scope
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance
| Milestone | What it lands | Done when |
|---|---|---|
| PXI0 — the spec | this doc set (landed with the grand epic's PX0) | merged and pushed with `orun spec push` |
| PXI1 — Capability routing and the AI manifest | see implementation plan | with no AI connection, the pinned app hides smart search and people |
| PXI2 — Smart search | see implementation plan | smart search returns relevant results for a labelled test set on stage with Workers AI and with an Immich ML server |
| PXI3 — OCR, captions and tags | see implementation plan | OCR search finds text in a sample set of screenshots |
| PXI4 — Faces and people | see implementation plan | with an Immich ML server connected through a Cloudflare Tunnel, the app shows people clusters for a sample library |
| PXI5 — More providers and ask-your-photos | see implementation plan | each provider manifest passes its probe on stage with a test key |
