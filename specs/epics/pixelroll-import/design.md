# pixelroll-import — design

Refines the grand design (`../pixelroll-photos-hub/design.md`). Worker and package names are confirmed against the bootstrapped repository when the first task of this epic starts.

## 1. The resource
`import_job` (id `imp_…`: tenant_id, library_id, source kind immich|takeout|picker|folder, source ref, state, counts, checkpoint, errors).

## 2. The API
`POST /v1/organizations/{org}/photos/libraries/{lib}/imports`, `GET …/imports/{imp}`, `POST …/imports/{imp}:cancel`.

## 3. The console
Library → Import: choose source, progress, errors list, and a summary of what could not be imported.

## 4. Events, secrets, and integrations
`immich-server` manifest (URL + API key, read-only). Takeout ZIPs are read from a connected storage location (we store nothing), streamed entry by entry. Picker API sessions via a Google OAuth connection. Events `photos.import.completed`.

## 5. Out of scope
Full Google Photos library export (the Library API no longer allows it); iCloud Photos.
