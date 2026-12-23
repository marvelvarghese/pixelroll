# storage-hub-worker: runbook

## Is it healthy?

`GET /v1/organizations/{org}/storage/health` through api-edge, signed in, answers `data.status: ok`.

## A large upload is stuck

`GET …/photos/uploads/{ups}` (as the person who started it) gives its `state` and `error`. The log line `storage.upload_check_failed` has the upload's id, the connection and an error code; what the provider answered is not logged, because it can hold an address that takes bytes. The object tries a check 12 times, with growing waits, then gives the upload up and removes what the provider holds of it. A bucket can also drop parts by itself: a lifecycle rule "abort incomplete multipart uploads after 7 days" is enough. R2 has it by default.

## Redeploy

Merge a change under `apps/storage-hub-worker/`; or the CI workflow's manual run with `component=storage-hub-worker`.
