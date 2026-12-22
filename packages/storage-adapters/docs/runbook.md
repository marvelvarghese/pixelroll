# storage-adapters: runbook

## Add a provider

1. Write `src/<provider>.ts` against `StorageAdapter`, from the provider's current API documentation, and export it from `src/index.ts`.
2. Write a fake in `tests/storage-adapters/src/fakes/` that copies the provider's behaviour, limits and errors included, and run the conformance suite on it.
3. Add it to `build()` in `tests/storage-adapters/src/live/conformance.live.ts`, and run the suite on a real account.

## It is not deployed on its own

A change here reaches stage and prod when storage-hub-worker deploys. `orun plan --changed` does not redeploy a Worker when only a package it bundles changes, so change the Worker in the same pull request or run the CI workflow by hand with `component=storage-hub-worker`.
