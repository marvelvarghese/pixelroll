# pixelroll-ai-integrations — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
`ai_connection` is an integrations connection with `ai.tasks` (probed), `ai.models` per task, monthly call cap. `ai_route` (library_id, task, ordered connection ids). Results: `derivative` rows kind caption|ocr_text|tags with model_id and created_at; `face` (fac_…: asset_id, model_id, bbox, vector id), `person` (per_…: cluster of faces). Vectors in Vectorize `vec-<model>-<dim>`, id `<asset_id>:<model>`, metadata `{tenant_id, library_id, kind}`.

## 2. The API
Immich: smart search (`/api/search/smart`), OCR search, people and faces endpoints, `server/features` reports `smartSearch`, `facialRecognition`, `ocr` per tenant. Platform: `GET|PUT /v1/organizations/{org}/photos/libraries/{lib}/ai` (routes and opt-in), `POST …/ai:reindex`, `DELETE …/ai/results?model=`.

## 3. The console
Integrations → add AI connection (probe results per task shown), Library → AI (per-task ordered routes, opt-in with provider named, 'new photos only' or 'backfill', call caps, re-index progress).

## 4. Events, secrets, and integrations
Manifests: `immich-ml` (URL; auth via Cloudflare Access service token headers, bearer/basic, or via home agent), `workers-ai` (the Cloudflare connection; `embeddinggemma-2`, captioning, OCR, chat), `openai-compatible` (base URL + key: Ollama, vLLM, LM Studio, LocalAI), `openai`, `anthropic`, `openrouter`, `huggingface`, `runpod`, `vast-ai`, `modal`; later Gemini/Vertex, Voyage, Jina. In-browser CLIP (ONNX Runtime Web) uploads vectors from the web app. Connect flow: `/ping`, then `/predict` on a bundled test image per task. Jobs batched through Queues; same token bucket and breaker as storage.

## 5. Out of scope
Training or hosting models; any AI feature without a user-connected model.
