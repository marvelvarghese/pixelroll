# storage-hub-worker: runbook

## Is it healthy?

`GET /v1/organizations/{org}/storage/health` through api-edge, signed in, answers `data.status: ok`.

## A large upload is stuck

`GET …/photos/uploads/{ups}` (as the person who started it) gives its `state` and `error`. The log line `storage.upload_check_failed` has the upload's id, the connection and an error code; what the provider answered is not logged, because it can hold an address that takes bytes. The object tries a check 12 times, with growing waits, then gives the upload up and removes what the provider holds of it. A bucket can also drop parts by itself: a lifecycle rule "abort incomplete multipart uploads after 7 days" is enough. R2 has it by default.

## A home agent is shown as offline

`GET …/storage/agents` asks each agent's `AgentSession` when it last said "ping"; after 75 seconds without one it is offline. The agent's own log on the machine says why it cannot connect. A deploy of this Worker or of api-edge can cut the channels; agents come back within seconds, and within five minutes after a longer outage. `agent.record_failed` in the log means that the `home_agent` row could not be written: the agent works, and its row is behind.

If an agent may be in the wrong hands, revoke it on the Agents page. That closes its channel and refuses its token at once, for good.

## Redeploy

Merge a change under `apps/storage-hub-worker/`; or the CI workflow's manual run with `component=storage-hub-worker`.

## A photo does not get its copies

`photos_repair` in the tenant's index shard has a row for each photo that lacks something, with the `reason` and when it is looked at next (`not_before`). `connections_full` and `connections_unavailable` wait for room or for the provider. `lost` means no copy is left to copy from. A failed copy is a `storage_transfer` row with its `error`; its photo is looked at again after an hour, then two, up to a day. Any change to a connection, or a PATCH that sets a value to what it is, starts a survey of every photo.

## Are the copies all right?

`POST …/storage/scrubs` checks them all now, `{"connectionId": …}` those on one connection, `{"read": true}` by reading every byte. `GET …/storage/scrubs` lists the last runs, and `…/scrubs/{scr}` the copies one found and whether each was repaired. `errors` counts copies whose provider did not answer: they are neither good nor bad, and are asked about again in the next run.

## A connection cannot be removed

`GET …/storage/connections/{con}` says how many `copies` are left and, under `drain.waiting`, what they wait for. Without another connection that can take them they stay. `POST …/drain` again starts another look at every photo.

## Somebody deleted a photo and wants it back

After PixelRoll's own trash (30 days) it is gone from PixelRoll, but its file is in `.photos/trash/` on each connection for that connection's `trashDays` more. Take it out there, by hand, and upload it again. A row of `photos_trash_file` that stays `waiting` has the reason in `error`.
