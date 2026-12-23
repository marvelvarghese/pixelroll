# Immich conformance (PX-21)

A black-box check that a stage virtual Immich server answers the pinned Immich release's API as the official app expects it.

- `run.mjs` signs a stage test user in (stage returns login codes inline), sets up photos and a virtual server for that user's workspace, creates an app password, signs the "app" in at the server's address, and walks the PX4 subset: the server group, sign-in, users/me, timeline, bulk-upload-check, the sync stream and its acks, logout. Every response is validated against its schema.
- `schemas/immich-px4.json` holds the JSON schemas of those responses, extracted from `open-api/immich-openapi-specs.json` in `immich-app/immich` at the pinned tag (`packages/contracts/immich/PINNED.md`). Re-extract them when the pin moves (immich-server epic, PXK5).
- `schemas/immich-pxi.json` adds the search, people and faces responses (ai-integrations epic), extracted the same way.
- `validate.mjs` is a dependency-free validator for the OpenAPI subset the spec uses; `node --test tests/immich-conformance/validate.test.mjs` tests it.

Why not Immich's own e2e suite: it resets Immich's Postgres database directly and signs up an admin, so it cannot run against PixelRoll. This lane checks the same wire contract from the outside.

Run it by hand:

```bash
API_URL=https://pixelroll-api-edge-stage.cookpool.workers.dev node tests/immich-conformance/run.mjs
```

CI runs it after every successful deploy of `main` (`.github/workflows/immich-conformance.yml`) and uploads the JSON report.
