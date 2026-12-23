# Immich conformance

Two checks that a virtual Immich server answers as the pinned release's app expects: Immich's own e2e suite against a server on this machine, and a black-box walk of a server on stage.

## Immich's own e2e API suite (PXK-11)

`e2e/` runs the suite of the pinned tag as it is; nothing of it is copied into this repository.

```bash
node tooling/immich/checkout.mjs ~/immich                             # once: Immich at the pinned commit
cd tests/immich-conformance
node e2e/suite.mjs ~/immich                                           # all of it, about half a minute
PORT=2301 VERBOSE=1 FAILURES=1 node e2e/run.mjs ~/immich album,shared-link      # some files, and what failed
node e2e/shapes.mjs ~/immich                                          # every line of a sync, against the spec
```

- `server.ts` is a virtual server made of the real gateway, photos-worker and storage-hub-worker, on SQLite and a bucket in memory. It stands in for what a virtual server leaves to PixelRoll (people signing up and leaving) and for the suite's own SQL and websocket (`shims/`): a face it writes into Immich's database becomes a face found here.
- `expected.json` lists the tests that should fail, each with why. **A test that fails without a reason fails the run, and so does one that passes with a reason:** take its line out when its feature comes. Never add a line to hide a failure in something that is built.
- `suite.mjs` writes `.out/report/immich-e2e.md` and `.json`; CI keeps them, and shows the first on the run's page.

CI runs it on a pull request that touches the gateway or what is behind it, and on `main`.

## A server on stage (PX-21)

A black-box check that a stage virtual Immich server answers the pinned Immich release's API as the official app expects it.

- `run.mjs` signs a stage test user in (stage returns login codes inline), sets up photos and a virtual server for that user's workspace, creates an app password, signs the "app" in at the server's address, and walks the PX4 subset: the server group, sign-in, users/me, timeline, bulk-upload-check, the sync stream and its acks, logout. Every response is validated against its schema.
- `schemas/immich-px4.json` holds the JSON schemas of those responses, extracted from `open-api/immich-openapi-specs.json` in `immich-app/immich` at the pinned tag (`packages/contracts/immich/PINNED.md`). Re-extract them when the pin moves (immich-server epic, PXK5).
- `schemas/immich-pxi.json` adds the search, people and faces responses (ai-integrations epic), extracted the same way.
- `validate.mjs` is a dependency-free validator for the OpenAPI subset the spec uses; `node --test tests/immich-conformance/validate.test.mjs` tests it.

Run it by hand:

```bash
API_URL=https://pixelroll-api-edge-stage.cookpool.workers.dev node tests/immich-conformance/run.mjs
```

CI runs it after every successful deploy of `main` (`.github/workflows/immich-conformance.yml`) and uploads the JSON report.
