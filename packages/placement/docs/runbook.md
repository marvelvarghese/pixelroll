# placement: runbook

## A photo goes to the wrong place

`POST /v1/organizations/{org}/storage/policies/{plc}:dry-run` shows which rule each of the newest photos falls under and where it would go. `POST …/storage/placement:dry-run` takes made-up connections, pools and rules, so a case can be tried without storage.

## It is not deployed on its own

A change here reaches stage and prod when storage-hub-worker deploys. `orun plan --changed` does not redeploy a Worker when only a package it bundles changes, so change the Worker in the same pull request or run the CI workflow by hand with `component=storage-hub-worker`.
