# pixelroll-ai-integrations — implementation plan

Milestones land in order. Each is one or more tasks, each task one pull request, each pull request landed with `orun pr land`. A milestone is marked ✅ here when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Task keys are proposals until minted in Orunbase (`task_create` with `adoptKey`); each contract file is written when its task starts.

## PXI0 — the spec
This doc set, landed in the grand epic's PX-1 pull request and attached to this epic with `orun spec push`.

**Done when**
- the five documents are on `main`
- `orun spec list --epic pixelroll-ai-integrations` shows them

## PXI1 — Capability routing and the AI manifest
The `ai` capability, probe-on-connect, per-library routes and opt-in, feature flags to the app, AI job queue with caps.

**Tasks**
- PXI-1 — AI capability and probes
- PXI-2 — Per-library routing and opt-in
- PXI-3 — Feature flags and job queue with caps

**Done when**
- with no AI connection, the pinned app hides smart search and people
- connecting a model enables exactly the features whose tasks its probe passed

## PXI2 — Smart search
Image and text embeddings into Vectorize per model; caption-then-embed fallback; Workers AI and Immich ML server providers; search endpoint; re-index on model switch.

**Tasks**
- PXI-4 — Embeddings into Vectorize per model
- PXI-5 — Workers AI and Immich ML providers
- PXI-6 — Smart search endpoint and re-index Workflow

**Done when**
- smart search returns relevant results for a labelled test set on stage with Workers AI and with an Immich ML server
- switching model re-indexes in the background while search keeps using the old vectors until coverage is 100%

## PXI3 — OCR, captions and tags
OCR and caption tasks via any vision-capable connection; results stored with model id; delete and re-run per model.

**Tasks**
- PXI-7 — OCR and captions tasks
- PXI-8 — Results per model: delete and re-run

**Done when**
- OCR search finds text in a sample set of screenshots
- deleting one model's results removes them and nothing else

## PXI4 — Faces and people
Face detect and embed via an Immich ML server or face-capable endpoint; DBSCAN clustering Workflow; people endpoints for the app.

**Tasks**
- PXI-9 — Face detection and embeddings
- PXI-10 — Clustering Workflow and people endpoints

**Done when**
- with an Immich ML server connected through a Cloudflare Tunnel, the app shows people clusters for a sample library

## PXI5 — More providers and ask-your-photos
OpenAI-compatible, OpenAI, Anthropic, OpenRouter, Hugging Face, RunPod, Vast.ai, Modal, in-browser CLIP; 'ask your photos' chat with tools over search.

**Tasks**
- PXI-11 — Model API providers
- PXI-12 — Rented GPU providers
- PXI-13 — In-browser CLIP
- PXI-14 — Ask your photos

**Done when**
- each provider manifest passes its probe on stage with a test key
- ask-your-photos answers a question using search results from the library

## Sequencing note
PXI1 lands first because the later milestones depend on its interfaces. Milestones are user-visible on stage before prod. Cross-epic order is set in the grand epic's sequencing note.
