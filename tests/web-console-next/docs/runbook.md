# web-console-next-tests — runbook

## How it deploys

Merges to `main` converge automatically: CI plans changed components
(`orun plan --changed`) and runs this component's lane via
`orun run --remote-state` with credential-free OIDC auth. The convergence
run is the deployment; the DAG orders this component after everything it
depends on. Failed lanes resume with `gh run rerun --failed`.

## Rollback

Revert the offending commit on `main`; the next convergence applies the
previous desired state. There is no out-of-band mutation to undo — the
repo is the source of truth.

## Verify

The lane itself is the gate: typecheck, lint, test, build. This package
has no deployed surface.

## Common failures

- **A dependent's lane fails to build after a change here**: the change
  was source-compatible but not type-compatible — run
  `pnpm typecheck` across the workspace before landing.

## Browser tests

`browser/` drives the built console in Chromium against the real Workers on
SQLite, with S3 servers in memory. They are not part of the lane: run them
before a pull request that changes a page.

```
cd apps/web-console-next && node_modules/.bin/next build && cd ../..
node tests/web-console-next/browser/run.mjs            # all of them
node tests/web-console-next/browser/run.mjs photos a11y  # some of them
```

Stop `next dev` first: it writes over the same `.next`. The pictures they use
are generated. `browser/timeline-speed.mjs` measures scrolling through 50,000
photos.

## On stage

`API_URL=https://… node tests/web-console-next/stage/people.mjs [logout|encryption|links|people]` checks that Logout ends a session on the server, that nobody can make an encrypted library while that is off, and that a link into the workspace is made and cancelled. With `GUEST_EMAIL` it also lets a second person into the test user's workspace by a link and takes them out again. Run it after a deploy of identity-worker, membership-worker or api-edge.
