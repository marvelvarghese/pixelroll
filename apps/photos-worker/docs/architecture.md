# photos-worker: architecture

- `src/router.ts`: `/health` (internal liveness) and `GET /v1/organizations/{org}/photos/health`. Org routes need the actor api-edge sets, and membership of the org (`src/access.ts`, via membership-worker); a non-member gets 404.
- `src/probes.ts`: the control shard and each index shard (a ping through `@saas/photos-db`), Images (reads a 1×1 PNG), Media (bound), the Workflow binding, storage-hub-worker's health.
- `src/pipeline.ts`: the `AssetPipeline` Workflow (`ASSET_PIPELINE`), one instance per asset: metadata from ranged reads (`@saas/media`), a thumbnail and a preview or an icon and why, a preview for a short video a browser may not play, the commit, and pairing a Live Photo's two files. Every step may run twice.
- `src/derive.ts`: what is made from a file, with the Images and Media Transformations limits. A refusal gives an icon; any other failure is retried, then recorded as a failed job.
- `src/jobs.ts`: `photos_job` holds the work not done yet: `GET …/photos/jobs`, `POST …/photos/jobs:retry`, and a daily sweep.
- `src/inspect.ts`: `POST …/photos/assets:inspect` runs the same code on a file without storing it.
- `src/serve.ts`: originals, previews and live photos' videos to a player, in ranges.
- `src/live.ts`: a still and a video with one content id become one item; the video is `hidden`. A motion photo's video is served from inside its own file.
- `src/open.ts`: what each route starts from: the tenant, its index, and what this person may see. `src/changes.ts` writes the change feed.
- `src/library.ts`, `src/timeline.ts`, `src/albums.ts`, `src/activities.ts`, `src/partners.ts`, `src/shared-links.ts`: the routes, one file a group; each begins with its routes and rules.
- `src/edits.ts`, `src/tags.ts`, `src/stacks.ts`, `src/memories.ts`, `src/search.ts`, `src/folders.ts`: what a person does with their photos (PXA3), the same way.
- `src/trash.ts`: the trash, deleting for good, and the files that go after. `src/replace.ts`: another file for a photo. `src/downloads.ts`, `src/zip.ts`: archives, streamed.
- `src/uploads.ts`: files too large for one request. It knows whose upload it is and what it becomes; storage-hub-worker moves and proves the bytes. An upload is its starter's alone: for anyone else it is not there, and it stops when they may no longer add to the library. A five-minute cron records what was proven after the client had gone.
- `src/resumable-draft.ts`: the same uploads for clients of the IETF resumable-upload draft: `POST` to a library's assets with `Upload-Complete`, then `HEAD` and `PATCH` on the upload. A left-over smaller than one part is kept in the UploadSession object until the rest of the part comes.
- `src/camera-folders.ts`: folders that a phone's cloud app fills. A cron looks through the file index for files the Immich app could not send and has storage-hub-worker fetch them.
- `src/media-jobs.ts`: videos over what Media Transformations takes wait in `photos_media_job`. Whoever serves the home agents claims them here for an agent, over a service binding, and hands in what it made.
- `src/imports/`: bringing photos in from where they are. `routes.ts` starts one and says how it is; `engine.ts` is the Workflow, whose every step does a bounded piece of what the rows (`photos_import`, `photos_import_item`) say is next; each source is a file (`folder.ts`, `immich.ts`). A folder's photos are taken in where they are: the file is the photo's first copy and stays the person's. `photos_adopted_file` says which files those are, and whatever deletes, moves, overwrites or locks a file asks it first (`packages/photos-db/src/adopted.ts`). Its owner may still change or delete it in their own app; until the next scrub looks, a photo can have one good copy fewer than is shown. Photos from elsewhere are copied: `bring.ts` takes a file in, held whole or, over 24 MB, through an upload that goes on where it was cut off; `words.ts` decides what the source said that the file does not, which is kept as a person's changes are; `sets.ts` fills the albums and tags once the photos are there. An Immich server is reached by `immich-client.ts` only: read-only calls to a checked address, no redirect followed. Its key is with integrations-worker, and is erased when the import is over.
- `src/store-asset.ts`: what a file becomes once it is stored, the same for a small upload and a large one.
- `src/scrub.ts`, `src/scrub-workflow.ts`: the weekly and daily scrubs, driven from here a few pages in each step; storage-hub-worker looks at the copies.
- `src/placement.ts`: puts photos in the repair queue for storage-hub-worker's keeper: stored with too few copies, or changed so that another rule may hold.
- `src/events.ts`: events for webhooks.
- `src/device-feed.ts`: the change feed a person's devices follow (PXA4). `src/feed.ts` is the one per library, which the Immich gateway reads.
- `src/share-visit.ts`: a shared link's visitor. The only routes without an actor; every request checks the link from the start.
- `src/encryption.ts`: libraries that are encrypted in people's own apps. It keeps a wrapped key it cannot open, takes only files that are encrypted, and keeps everything that would have to read a photo away from them. The encryption is in `packages/sdk/src/photo-encryption.ts`; what is lost with the key is in `packages/sdk/docs/encrypted-libraries.md`.
- `src/thumbs.ts`: thumbnail rendering through the Cache API, kept from the PX1 spike; not routed.
- `src/ai/`: photo AI (ai-integrations epic). No model is built in. `providers.ts` lists what can be connected; `probe.ts` finds out what a connection can do; `library-settings.ts` keeps a library's opt-in, routes and consents; `enqueue.ts` is where the pipeline hands over; `ai-runner.ts` is the `AiRunner` Durable Object (one per tenant), which runs jobs from the index shard (`runner.ts`) and counts calls against each connection's monthly cap (`governor.ts`); `preview.ts` is the only source of pictures sent to a model, and reads previews only; `safe-endpoint.ts` decides where a model may be; `model-calls.ts` speaks the three protocols.

Who sees which photo is one SQL condition in `@saas/photos-db` (`library-access.ts`); no route decides it for itself.

Data: every query goes through `@saas/photos-db` (tenant-scoped); the lint rule refuses raw D1 calls here.

Bindings per environment (stage, prod): `DB_CONTROL`, `DB_IDX_00`–`DB_IDX_03`, `PLATFORM_DB` (D1), `IMAGES`, `MEDIA`, `ASSET_PIPELINE` (Workflow `pixelroll-asset-pipeline-<env>`), `AI_RUNNER` (Durable Object), `STORAGE_HUB_WORKER`, `MEMBERSHIP_WORKER`, `INTEGRATIONS_WORKER` (services). The wrangler config is rendered from `wrangler.template.jsonc` at deploy time.
