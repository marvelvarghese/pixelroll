# photos-worker: architecture

- `src/router.ts`: routes. `/health` (internal liveness) and `/v1/organizations/{org}/photos/health`, which probes every binding.
- `src/probes.ts`: one probe per binding: the index shard (`SELECT 1`), the Images binding (reads a 1×1 PNG), the Media binding (bound), storage-hub-worker (its storage health).
- `src/pipeline.ts`: the `AssetPipeline` Workflow class, bound as `ASSET_PIPELINE`. In the PX1 spike it runs two probe steps; PX-14 makes it the asset pipeline (EXIF, thumbnails, previews, replica commit).

Bindings per environment (stage, prod): `DB_IDX_00` (D1), `IMAGES`, `MEDIA`, `ASSET_PIPELINE` (Workflow `pixelroll-asset-pipeline-<env>`), `STORAGE_HUB_WORKER` (service). The wrangler config is rendered from `wrangler.template.jsonc` at deploy time.

The actor comes from api-edge (`x-actor-subject-id`); the worker refuses requests without one.
