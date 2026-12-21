# pixelroll-photos-api: design

This refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
The index-shard tables of grand design §1.2: album, album_asset, shared_link, partner, tag, asset_tag, stack, stack_asset, memory, activity, and the EXIF fields on `asset`. A `change` table (id, tenant_id, library_id, entity, entity_id, op, at) feeds the change feed. Derived files live in `.photos/thumbs/`, `.photos/previews/` and `.photos/video/` on the library's home connection.

## 2. The API
All routes are under `/v1/organizations/{org}/photos/`, in the baseline `{ data, meta }` envelope, with the baseline's error codes plus `asset_not_found`, `album_forbidden` and `share_expired`:
- **assets:** list, get, update metadata, favourite, archive, trash, restore, delete, replace, statistics, original and thumbnail streams (range requests or a redirect to a provider signed link);
- **timeline:** buckets and bucket contents, filtered by library, person, album and visibility;
- **albums**, **shared links** (public share pages on PixelRoll's own web app), **partners**, **activities**;
- **tags**, **stacks**, **memories**, **map** (markers, places, cities), **search** (metadata and suggestions);
- **downloads:** streamed archives;
- **folders:** a path view over the library;
- **jobs:** pipeline and Workflow status;
- **changes:** `GET …/changes?since=<cursor>&device=<id>` and `POST …/changes:ack`, the change feed that our web app, the CLI and the Immich gateway's sync use.

Smart search, people and faces belong to the AI epic (PXI). Their routes answer `feature_off` until a model is connected.

## 3. The console
No new console pages. PixelRoll's photos web app (console epic PXC) uses these endpoints through the SDK.

## 4. Events, secrets, and integrations
The pipeline is: metadata (a ranged read of the head, an exifr-style parser, QuickTime atoms for video) → thumbnail and preview via the Images binding (HEIC input; RAW uses the embedded preview) → video preview via Media Transformations (<100 MB, H.264) → AI tasks (if enabled) → done. Events are `photos.asset.*` and the webhook is `asset.created`. Every write appends to `change` in the same D1 transaction.

## 5. Out of scope
- Immich's REST shapes. The gateway (PXK) translates them.
- Large uploads and RUFH (PXU).
- Smart search, OCR and faces (PXI).
- Video over 100 MB (PXG and PXU).
- Imports (PXM).
