# photos-worker: runbook

## Is it healthy?

`GET /v1/organizations/{org}/photos/health` through api-edge, signed in. `data.status` is `ok` when every check passes; `data.checks` names the one that does not.

| check | failing means |
|---|---|
| `indexShard` | the D1 shard is unbound (wiring missing `photos_idx_00_id`) or unreachable |
| `images` | the Images binding is unbound or Images is not enabled on the account |
| `media` | the Media Transformations binding is unbound |
| `workflow` | the `ASSET_PIPELINE` Workflow is unbound |
| `storageHub` | storage-hub-worker is not deployed or refuses the call |

## Redeploy

Merge a change under `apps/photos-worker/`; or the CI workflow's manual run with `component=photos-worker`.
