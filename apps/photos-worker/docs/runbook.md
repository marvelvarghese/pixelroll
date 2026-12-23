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

## Photos have no thumbnail

`GET …/photos/jobs` lists what failed and why. `POST …/photos/jobs:retry` runs failed and stuck files again; the 04:00 UTC cron does the same, up to five times a file.

| reason | meaning |
|---|---|
| `media_<code>` | Images or Media Transformations failed with that code ([Images](https://developers.cloudflare.com/images/reference/troubleshooting/)) |
| `not_found`, `connection_tripped`, `provider_rate_limited` … | storage-hub could not read the original; see the storage page |
| `internal_error` | ours: find the Workflow instance named after the asset id |

An icon is not a failure: `details.iconReason` on the asset says why there is no picture (`no_preview`: a RAW without one; `too_large`, `too_long`: over what the services take; `refused_<code>`).

## A large video did not come in from its camera folder

`GET …/photos/camera-folders` says whether the folder is `on`, or why it stopped, and when it was last looked through (every ten minutes). A stopped one is removed and added again by someone who may. The file must be in the file index first: OneDrive, Dropbox and Google Drive are listed every 15 minutes, everything else once a day unless someone asks (`files:refresh`). Files of 95 MB and less are left to the app. `photos_camera_file` on the tenant's index shard has what was done with each file, and `photos_upload` how far it is.

## An import does not go on

Its starter sees `problem` in `GET …/photos/imports/{imp}`. While `state` is `running` it goes on by itself: it waits, up to an hour at a time, for storage that does not answer or is paused, and for thumbnails when more than 200 are still to be made in that library. `failed` needs a person: `:resume` goes on where it was and tries failed files again. `library_forbidden` and `not_a_manager`: whoever started it may no longer do so. An import that said nothing for three hours has lost its Workflow and is taken up by the 04:00 UTC cron. The Workflow instance is named `<import id>-<run>-<leg>`; `run` is in the row, and an instance of an older run ends by itself.

For an Immich server: `source_unavailable` is a server that does not answer from the internet, `source_refused` a key that was deleted there or lost a permission, `key_needed` a key erased here because the import had ended. `:resume` takes `{apiKey}` of the same Immich user for the last two. `storage_full` goes on by itself when there is room.

For a Takeout: a ZIP listed as `damaged` was cut short on its way to the storage, or is a part of an export that is not a ZIP by itself; `not_takeout` has nothing of Google Photos in it. A `.tgz` export is not read: ask Google for ZIP files. A photo whose sidecar is in a ZIP that is not there comes in with the date in its file, or else in its name. Several exports can be in one folder: they are told apart by the time in their ZIPs' names (`takeout-20240131T101500Z-001.zip`). If somebody renamed them, a sidecar is looked for in the same ZIP, then in ZIPs of the same name but for the number at its end; where it is still not clear whose it is, the photo comes without it. Better: one folder for each export.

Choosing from Google Photos: "Not available yet" in the console, and `provider_not_configured` from the API, until `GOOGLE_PHOTOS_CLIENT_ID` and `GOOGLE_PHOTOS_CLIENT_SECRET` are set for integrations-worker; `selection_expired` when nothing was chosen in time or Google has dropped the selection, and a new import is the way on.

## Videos wait for a thumbnail

`largeVideos.waiting` in `GET …/photos/jobs` counts videos too large for PixelRoll to make a thumbnail of. They wait for a home agent and are not a fault.

## Deleted photos' files are still on storage

`photos_file_delete` on the tenant's index shard has a row for each file still to be deleted, with the last `error` and when it is tried next (`not_before`). The 04:00 UTC cron tries again, up to 30 times. `connection_read_only` means the connection was made read-only: its files stay until it is writable. After 30 tries the row stays and is not tried again; set `attempts` to 0 once the cause is gone.

## AI jobs do not run

`GET /v1/organizations/{org}/photos/libraries/{lib}/ai` shows what waits and what failed; `GET …/photos/ai/connections` shows each model's last check, its calls this month and whether it is resting (`tripped`). A model at its monthly cap waits for the next month or a higher cap. Photos of a paused model, or one that failed its last check, wait for it; nothing of theirs is read meanwhile. `POST …/photos/ai/connections/{aic}:probe` checks a model and wakes the jobs. The daily cron wakes them too.

## Redeploy

Merge a change under `apps/photos-worker/`; or the CI workflow's manual run with `component=photos-worker`.

## Encrypted libraries are refused (`feature_off`)

That is how it should be: nobody can make one until people from outside have reviewed the encryption, and the owner of PixelRoll has decided to offer it. `GET …/photos/tenants/current` says `encryptedLibraries: false`. To switch it on, set the var `ENCRYPTED_LIBRARIES` to `"true"` for that environment in `wrangler.template.jsonc` and merge it. Switching it off again stops new ones only; those there are go on working.

## Somebody cannot open their encrypted library

With the recovery key they can, and set a new passphrase. Without the passphrase and the recovery key nobody can, and there is nothing in the database that would help. Say so.
