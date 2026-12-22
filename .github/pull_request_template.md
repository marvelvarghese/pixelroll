<!--
One task per pull request (CONTRIBUTING.md): the branch is orun/<KEY>-<slug>,
every commit carries the trailer `Orun-Task: <KEY>`, and the task's contract
is tasks/<KEY>.TaskContract.yaml. No key yet? Say so and a maintainer gives one.
-->

## What and why

<!-- What changes, and why, in two paragraphs at most. Link the issue. -->

## How it was tested

- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm test`
- [ ] `node tooling/attribution/check.mjs` (any file ported from another project has its header and a NOTICE entry)
- [ ] Tests added or changed for the behaviour this changes
- [ ] The diff stays inside the contract's `affects`

## Departures

<!-- Anything that differs from the epic's design.md, or "None". A milestone's last task also updates its IMPLEMENTATION-STATUS.md. -->

<!-- orun:manifest
{"version":1,"task":"<KEY>","epic":"<epic-slug>","skills":[]}
-->
