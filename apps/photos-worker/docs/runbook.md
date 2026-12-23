# photos-worker: runbook

## Is it healthy?

`GET /v1/organizations/{org}/photos/health` through api-edge, signed in as a member of the org. `data.status` is `ok` when every check passes; `data.checks` names the one that does not.

| check | failing means |
|---|---|
| `controlShard` | `DB_CONTROL` unbound (wiring missing `photos_control_id`) or unreachable |
| `indexShards[n]` | `DB_IDX_0n` unbound or unreachable |
| `images` | the Images binding is unbound or Images is not enabled on the account |
| `media` | the Media Transformations binding is unbound |
| `workflow` | the `ASSET_PIPELINE` Workflow is unbound |
| `storageHub` | storage-hub-worker is not deployed, refuses the call, or reports degraded |

A 404 on the route for a signed-in user means they are not a member of that org. A 503 "Membership service unavailable" means membership-worker did not answer.

## AI jobs do not run

`GET /v1/organizations/{org}/photos/libraries/{lib}/ai` shows what waits and what failed; `GET …/photos/ai/connections` shows each model's last check, its calls this month and whether it is resting (`tripped`). A model at its monthly cap waits for the next month or a higher cap. Photos of a paused model, or one that failed its last check, wait for it; nothing of theirs is read meanwhile. `POST …/photos/ai/connections/{aic}:probe` checks a model and wakes the jobs. The daily cron wakes them too.

## Redeploy

Merge a change under `apps/photos-worker/`; or the CI workflow's manual run with `component=photos-worker`.
