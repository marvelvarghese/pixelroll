# photos-worker: architecture

- `src/router.ts`: `/health` (internal liveness) and `GET /v1/organizations/{org}/photos/health`. Org routes need the actor api-edge sets, and membership of the org (`src/access.ts`, via membership-worker); a non-member gets 404.
- `src/probes.ts`: the control shard and each index shard (a ping through `@saas/photos-db`), Images (reads a 1×1 PNG), Media (bound), the Workflow binding, storage-hub-worker's health.
- `src/pipeline.ts`: the `AssetPipeline` Workflow (`ASSET_PIPELINE`). PX-14 gives it its steps.
- `src/thumbs.ts`: thumbnail rendering through Images and the Cache API, kept from the PX1 spike for PX-14.

Data: every query goes through `@saas/photos-db` (tenant-scoped); the lint rule refuses raw D1 calls here.

Bindings per environment (stage, prod): `DB_CONTROL`, `DB_IDX_00`–`DB_IDX_03` (D1), `IMAGES`, `MEDIA`, `ASSET_PIPELINE` (Workflow `pixelroll-asset-pipeline-<env>`), `STORAGE_HUB_WORKER`, `MEMBERSHIP_WORKER` (services). The wrangler config is rendered from `wrangler.template.jsonc` at deploy time.
