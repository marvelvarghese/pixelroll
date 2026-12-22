# storage-hub-worker: runbook

## Is it healthy?

`GET /v1/organizations/{org}/storage/health` through api-edge, signed in, answers `data.status: ok`.

## Redeploy

Merge a change under `apps/storage-hub-worker/`; or the CI workflow's manual run with `component=storage-hub-worker`.
