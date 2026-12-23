# media: runbook

## A file reads wrong

1. Add it to the corpus (`tests/media/docs/runbook.md`) with what it should read as, or build its structure in `tests/media/src/media.test.ts`.
2. Fix the reader, and run the corpus again.

## It is not deployed on its own

A change here reaches stage and prod when photos-worker deploys. `orun plan --changed` does not redeploy a Worker when only a package it bundles changes, so change the Worker in the same pull request or run the CI workflow by hand with `component=photos-worker`.
