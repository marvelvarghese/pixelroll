# pixelroll-ai-integrations (PXI) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXI0 — the spec | ✅ Shipped with PX0 | [#3](https://github.com/marvelvarghese/pixelroll/pull/3) |
| PXI1 — Capability routing and the AI manifest | ⚠️ Shipped 2026-12-23; the checks on real models are the owner's (below) | [#55](https://github.com/marvelvarghese/pixelroll/pull/55) |
| PXI2 — Smart search | ⏸ Paused by the owner (PXI-4, PXI-5, PXI-6) | |
| PXI3 — OCR, captions and tags | ⚠️ Shipped 2026-12-23; the check on a real model is the owner's (below) | [#61](https://github.com/marvelvarghese/pixelroll/pull/61) |
| PXI4 — Faces and people | ⚠️ Shipped 2026-12-23; the check with an ML server and a phone is the owner's (below) | [#61](https://github.com/marvelvarghese/pixelroll/pull/61) |
| PXI5 — More providers and ask-your-photos | ⚠️ PXI-11 and PXI-12 shipped 2026-12-23, the checks with real keys are the owner's (below); PXI-13 and PXI-14 are paused with smart search | [#61](https://github.com/marvelvarghese/pixelroll/pull/61) |

## Paused
Smart search was paused by the owner on 2026-12-22, and in-browser CLIP (PXI-13) and "ask your photos" (PXI-14) depend on it. The Cloudflare connection has no Vectorize permission, and nothing here uses Vectorize. `smartSearch` is `false` in the native API's type and in every virtual server's `server/features`. Of PXI-5, only the parts of the Workers AI and Immich ML providers that captions, OCR and faces need are built: no embedding task exists.

## As built
- **PXI-1, connections.** Providers are manifests in `apps/photos-worker/src/ai/providers.ts`: `immich-ml` (faces, OCR), `openai-compatible` and `workers-ai` (captions, OCR). A connection is probed on two bundled pictures, a line of text and a public-domain NASA portrait, and can do what the answers show. Keys are in integrations custody, in a table of their own. An address must be a public https host name; it is checked when stored and before each call, and redirects are refused.
- **PXI-2, opt-in.** `photos_library.ai_optin` holds the opt-in, the ordered connections per task, and who agreed to each destination and when. Only the library's owner can change it: running the workspace is not enough to send someone's photos to a model. Models themselves are connected by the workspace's owners and admins.
- **PXI-3, jobs and flags.** The pipeline queues tasks after `commit` (`ai/enqueue.ts`). One `AiRunner` Durable Object per tenant runs them from `photos_ai_job` and holds each connection's pace, breaker and monthly count. The opt-in, the photo and the connections are read again just before each call, and an answer that comes after AI was switched off is not kept. While a model is paused, at its cap or failing its check, its photos wait and nothing is read for them. Captions, tags and OCR text are kept per model (`photos_ai_result`).
- **PXI-7, captions and text.** `GET …/libraries/{lib}/ai/search?q=&in=ocr|caption` finds photos by what they say or show, newest first. The index is trigrams (FTS5), because OCR engines run words together: Immich's own returned `PIXELROLL4827` for "PIXELROLL 4827". The Immich app's `POST /search/metadata` works with `ocr` and the filters a photo itself answers; others are refused until PXK builds them. `POST /search/smart` answers 400, as Immich does when it is off.
- **PXI-8, results per model.** `GET|DELETE …/libraries/{lib}/ai/results` lists each model's results and deletes one model's. `ai:reindex` with `missing` covers what the current models have not done.
- **PXI-9, faces without Vectorize.** Each face is a row in the tenant's index shard: its box and its embedding as 8-bit numbers (about 700 bytes). `buffalo_l` and Immich's other face models work through `immich-ml`.
- **PXI-10, people.** One `PeopleIndex` Durable Object per library holds its embeddings in memory (26 MB for 50,000 faces) and compares exactly: DBSCAN with Immich's own numbers, a distance of 0.5 and three faces. One comparison with 50,000 faces takes some 30 ms. That is the size it is built for; past 50,000 faces in a library, new faces still join people already known but do not start new ones. Native routes list, name, merge, hide and forget people and move single faces; the Immich app gets `/people`, `/faces`, `/search/person`, `personIds` in search, and the `PeopleV1` and `AssetFacesV3` streams. A face in a locked photo is there for the photo's owner only: locking and unlocking (`POST …/assets:update`) put its faces in the feed again, and everyone else's devices are told they are gone. So is a person whose every face is in such photos: not in the list, the count or the feed, and 404 by id. Deleting a photo for good deletes its faces and embeddings in the same batch. Replacing its file does the same, names given to its faces included, and the new picture is queued for every task that is on. Only a photo that has been processed is sent to a model: one whose processing failed is skipped until it succeeds. What is known of one photo follows the Photos API's rule for who may see it (`readableAssets`).
- **PXI-11, model APIs.** `openai`, `anthropic`, `openrouter` and `huggingface`, for captions and text. The probe also finds out how a model wants to be asked (with a schema, with less reasoning, or plainly) and keeps the first way it accepts.
- **PXI-12, rented GPUs.** `runpod` (a serverless vLLM endpoint), `modal` (a deployed server behind a proxy token) and `vast-ai` (an instance's Cloudflare tunnel). A sleeping machine answers 503, 524 or a redirect, which counts as "not yet": it is rested and tried again, and no photo is given up on. For faces on a rented GPU, run Immich's ML server there and connect it as `immich-ml`.
- **Fixed on the way.** `GET /assets/{id}` on a virtual server gave `duration` as text; the pinned v4 app reads milliseconds. Tests now check whole responses against Immich's schemas, not only their required fields.

## Verified
- The `immich-ml` provider, by its probe, against Immich v4.0.1's own machine-learning server run from its source (`IMMICH_ML_URL=… pnpm --filter @saas/photos-worker-tests test`). Its recorded answers are the fixtures CI uses.
- Grouping, with the real `buffalo_l` model: 306 photos of the public LFW set, 25 people with 8 to 12 photos each and 40 people seen once. All 25 were found, nobody was split, no face was in a wrong group and no stranger was grouped, in three different orders; 6 of 266 faces were left out.
- On stage after #61, signed in: the ten providers, search, results, and making, changing, merging and forgetting a person, on D1; a server that is no model is refused after a real probe. On prod, without a session: the routes answer 401 and custody is not reachable.
- Everything else on fakes written from each provider's documentation.

## Not tested
- A real AI model on stage or prod (below).
- On stage or prod, what happens to a photo's text and faces when it is locked, replaced or deleted for good: the test account has no storage connection, so it cannot take a photo. Tests run it through the real upload, storage and pipeline code on SQLite.
- How long the people queries take on D1. On local SQLite, with 60,000 photos, 100,000 faces and 2,000 people: the list 190 ms, the count 193 ms, 1,000 people for the feed 78 ms.

## Open for the owner
Each needs a model of the owner's. In the console open AI, connect it, choose it for a library, and upload a photo.
- **An Immich ML server through a Cloudflare Tunnel.** Run `ghcr.io/immich-app/immich-machine-learning:v4.0.1`, publish port 3003 through a tunnel at a host name, and protect that name with Cloudflare Access and a service token (policy action Service Auth). Connect it with "Cloudflare Access service token".
- **People in the pinned app.** With that server chosen for People and a few dozen photos of the same people uploaded, open the Immich app signed in to the virtual server: People shows them after the next sync.
- **Workers AI.** A Cloudflare account ID and an API token with Workers AI Read and Workers AI Edit.
- **An OpenAI-compatible server**, for example Ollama behind a tunnel, with a model that takes images.
- **OpenAI, Anthropic, OpenRouter, Hugging Face.** An API key of each (Hugging Face: a fine-grained token with permission for Inference Providers) with some credit. Set a monthly limit when connecting.
- **Runpod.** A serverless endpoint with the vLLM worker and a model that takes images: its endpoint ID and an API key.
- **Modal.** A deployed vLLM server that is not `unauthenticated`: its address and a proxy token (`wk-…`, `ws-…`).
- **Vast.ai.** An instance with vLLM: its `trycloudflare.com` address and its `WEB_PASSWORD` or `OPEN_BUTTON_TOKEN`.

Not confirmed by any documentation we found, so worth a look when a key is there: that Hugging Face's router and Workers AI take pictures as data URLs (their schemas only say `url`), and what they answer to a bad token.

## Departures from the design
- **No Vectorize and no clustering Workflow for faces.** The connection has no Vectorize permission, and exact comparison is enough for one library. A Durable Object keeps what a Workflow would have to read again at every step.
- **Faces have one current model per photo**, not one set per model: embeddings of two models cannot be compared, and names should outlive a change of model. Deleting a model's faces removes the people nobody is left of, with their names.
- A person belongs to a library, so everyone who uses it sees the same people. Immich keeps people per user.
- Search over captions and OCR text answers as long as there are results, also when no model is connected any more: the text is the library's. The `ocr` flag the app reads is stricter, and needs a working model.
- **No Queue.** Jobs are rows in the tenant's index shard, run by a Durable Object with an alarm. It needs no new Cloudflare resource, it makes the monthly cap exact because every call passes one place, and the same row records what was done.
- `ai_connection` and `ai_route` are `photos_ai_connection` and `photos_library.ai_optin` in the photos control shard, not rows of the integrations context, which holds only the key: photos-worker is the only one to use them.
- Results have their own table instead of `derivative` rows, whose `kind` check cannot be changed in SQLite and which has no place for text. Tags are kept with the caption that came with them.
- The breaker is a smaller one than storage's ConnectionGovernor, because all of a tenant's calls already come from one object.
- Vast.ai's own serverless proxy is not offered: its documentation says it refuses pictures. An address by number and port is refused too, because its certificate is self-signed.
- A server without a sign-in can be connected, with a plain warning; the design's home agent route comes with PXG.
