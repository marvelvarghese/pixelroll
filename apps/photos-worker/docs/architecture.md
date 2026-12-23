# photos-worker: architecture

- `src/router.ts`: `/health` (internal liveness) and `GET /v1/organizations/{org}/photos/health`. Org routes need the actor api-edge sets, and membership of the org (`src/access.ts`, via membership-worker); a non-member gets 404.
- `src/probes.ts`: the control shard and each index shard (a ping through `@saas/photos-db`), Images (reads a 1×1 PNG), Media (bound), the Workflow binding, storage-hub-worker's health.
- `src/pipeline.ts`: the `AssetPipeline` Workflow (`ASSET_PIPELINE`). PX-14 gives it its steps.
- `src/thumbs.ts`: thumbnail rendering through Images and the Cache API, kept from the PX1 spike for PX-14.
- `src/ai/`: photo AI (ai-integrations epic). No model is built in. `providers.ts` lists what can be connected; `probe.ts` finds out what a connection can do; `library-settings.ts` keeps a library's opt-in, routes and consents; `enqueue.ts` is where the pipeline hands over; `ai-runner.ts` is the `AiRunner` Durable Object (one per tenant), which runs jobs from the index shard (`runner.ts`) and counts calls against each connection's monthly cap (`governor.ts`); `preview.ts` is the only source of pictures sent to a model, and reads previews only; `safe-endpoint.ts` decides where a model may be; `model-calls.ts` speaks the three protocols. `people-index.ts` is the `PeopleIndex` Durable Object (one per library), which groups faces (`cluster.ts`); `people.ts` has the people routes.

Data: every query goes through `@saas/photos-db` (tenant-scoped); the lint rule refuses raw D1 calls here.

Bindings per environment (stage, prod): `DB_CONTROL`, `DB_IDX_00`–`DB_IDX_03` (D1), `IMAGES`, `MEDIA`, `ASSET_PIPELINE` (Workflow `pixelroll-asset-pipeline-<env>`), `AI_RUNNER`, `PEOPLE_INDEX` (Durable Objects), `STORAGE_HUB_WORKER`, `MEMBERSHIP_WORKER`, `INTEGRATIONS_WORKER` (services). The wrangler config is rendered from `wrangler.template.jsonc` at deploy time.
