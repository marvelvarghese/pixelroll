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
