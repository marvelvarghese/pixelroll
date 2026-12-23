# photos-worker: architecture

- `src/router.ts`: `/health` (internal liveness) and `GET /v1/organizations/{org}/photos/health`. Org routes need the actor api-edge sets, and membership of the org (`src/access.ts`, via membership-worker); a non-member gets 404.
- `src/probes.ts`: the control shard and each index shard (a ping through `@saas/photos-db`), Images (reads a 1×1 PNG), Media (bound), the Workflow binding, storage-hub-worker's health.
- `src/pipeline.ts`: the `AssetPipeline` Workflow (`ASSET_PIPELINE`), one instance per asset: metadata from ranged reads (`@saas/media`), a thumbnail and a preview or an icon and why, a preview for a short video a browser may not play, the commit, and pairing a Live Photo's two files. Every step may run twice.
- `src/derive.ts`: what is made from a file, with the Images and Media Transformations limits. A refusal gives an icon; any other failure is retried, then recorded as a failed job.
- `src/jobs.ts`: `photos_job` holds the work not done yet: `GET …/photos/jobs`, `POST …/photos/jobs:retry`, and a daily sweep.
- `src/inspect.ts`: `POST …/photos/assets:inspect` runs the same code on a file without storing it.
- `src/serve.ts`: originals, previews and live photos' videos to a player, in ranges.
- `src/live.ts`: a still and a video with one content id become one item; the video is `hidden`. A motion photo's video is served from inside its own file.
- `src/thumbs.ts`: thumbnail rendering through the Cache API, kept from the PX1 spike; not routed.
- `src/ai/`: photo AI (ai-integrations epic). No model is built in. `providers.ts` lists what can be connected; `probe.ts` finds out what a connection can do; `library-settings.ts` keeps a library's opt-in, routes and consents; `enqueue.ts` is where the pipeline hands over; `ai-runner.ts` is the `AiRunner` Durable Object (one per tenant), which runs jobs from the index shard (`runner.ts`) and counts calls against each connection's monthly cap (`governor.ts`); `preview.ts` is the only source of pictures sent to a model, and reads previews only; `safe-endpoint.ts` decides where a model may be; `model-calls.ts` speaks the three protocols. `people-index.ts` is the `PeopleIndex` Durable Object (one per library), which groups faces (`cluster.ts`); `people.ts` has the people routes.

Data: every query goes through `@saas/photos-db` (tenant-scoped); the lint rule refuses raw D1 calls here.

Bindings per environment (stage, prod): `DB_CONTROL`, `DB_IDX_00`–`DB_IDX_03` (D1), `IMAGES`, `MEDIA`, `ASSET_PIPELINE` (Workflow `pixelroll-asset-pipeline-<env>`), `AI_RUNNER`, `PEOPLE_INDEX` (Durable Objects), `STORAGE_HUB_WORKER`, `MEMBERSHIP_WORKER`, `INTEGRATIONS_WORKER` (services). The wrangler config is rendered from `wrangler.template.jsonc` at deploy time.
