# storage-hub-worker: runbook

## Is it healthy?

`GET /v1/organizations/{org}/storage/health` through api-edge, signed in, answers `data.status: ok`.

## Redeploy

Merge a change under `apps/storage-hub-worker/`; or the CI workflow's manual run with `component=storage-hub-worker`.

## A photo does not get its copies

`photos_repair` in the tenant's index shard has a row for each photo that lacks something, with the `reason` and when it is looked at next (`not_before`). `connections_full` and `connections_unavailable` wait for room or for the provider. `lost` means no copy is left to copy from. A failed copy is a `storage_transfer` row with its `error`; its photo is looked at again after an hour, then two, up to a day. Any change to a connection, or a PATCH that sets a value to what it is, starts a survey of every photo.
