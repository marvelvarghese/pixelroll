# Contributing to PixelRoll

Thank you for helping. PixelRoll is free software under the
[GNU AGPL v3](LICENSE); by contributing you agree that your contribution is
licensed under it too. Please read the [code of conduct](CODE_OF_CONDUCT.md)
first, and report security problems privately as [SECURITY.md](SECURITY.md)
says, never in a public issue.

## Before you start

- **Small fixes** (a typo, a broken link, a failing test with an obvious
  cause): open a pull request directly.
- **Anything larger**: open an issue first (the "Feature or change" form),
  so we can agree on the approach before you spend time on it. The design
  of record lives in [`specs/epics/`](specs/epics/); a change that departs
  from one says so.
- **Bugs**: use the "Bug report" form and say how to reproduce it.

## How a change lands

Every change in this repository lands the same way. It is what the
`orun/compliance` check reads on each pull request, so following it keeps
the check green.

1. **A task.** Each change belongs to a task with a key (`PXO-3`, `PX-21`).
   If your change has none, say so in the issue or the pull request and a
   maintainer creates one and tells you its key.
2. **A contract.** The task's contract is `tasks/<KEY>.TaskContract.yaml`:
   its goal, `affects` (the paths your change may touch), and `doneWhen`
   (observable facts). Copy a recent one. The maintainer attaches it to the
   task; you keep your diff inside `affects`, or widen it in the same pull
   request and say why.
3. **A branch** named `orun/<KEY>-<slug>`, the slug lowercase
   `[a-z0-9-]`: `git checkout -b orun/PXO-3-community-files`.
4. **Commits** with the task's trailer:
   `git commit --trailer "Orun-Task: <KEY>" -m "<what changed, as a sentence>"`.
   Every commit on the branch carries it.
5. **Checks** before you push:

   ```bash
   pnpm install
   pnpm typecheck
   pnpm lint
   pnpm test
   node tooling/attribution/check.mjs
   ```

   With the `orun` CLI, `orun validate --intent intent.yaml` and
   `orun plan --changed --intent intent.yaml` show what CI will run.
6. **A pull request**, one task per pull request. The template asks what
   and why, how you tested it, and ends with the manifest block that names
   the task; fill it in.
7. **Review and landing.** A maintainer reviews it; when every check is
   green it is squash-merged, and the merge deploys it to `stage` and then
   `prod`. A milestone's last task also updates its epic's
   `IMPLEMENTATION-STATUS.md`.

The fleet rules check (`.github/workflows/fleet-rules.yml`) runs on every
pull request: a Worker is public only if `tests/config-worker` lists it, and
every service binding in a wrangler template is a `dependsOn` edge in the
Worker's `component.yaml`.

## Code from other projects

PixelRoll serves an API compatible with the Immich app, and a few files are
derived from Immich (AGPL-3.0). Any file you port or derive from another
project:

- starts with a header naming its source:
  `// Ported from immich-app/immich <path> @ <commit> (AGPL-3.0)`
  (in JSON, the top-level `"$comment"`);
- is listed in [NOTICE](NOTICE) under "Ported files".

The attribution check (`.github/workflows/attribution.yml`) fails a pull
request that adds a ported file without both. Only port code whose licence
is compatible with AGPL-3.0.

The product's name never includes "Immich"; refer to the app descriptively
("works with the Immich app").

## Where things are

[AGENTS.md](AGENTS.md) is the map: what each directory holds, what not to
hand-edit (rendered `wrangler.jsonc`, `pnpm-lock.yaml`,
`ai/context/deployment.md`), and how schema changes are added. Each
component documents itself in its `docs/` (overview, architecture,
runbook).

To run your own instance, see the [self-host guide](docs/self-host/).
