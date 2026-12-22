# storage-adapters-tests: architecture

- `src/conformance.test.ts`: every adapter through `@saas/storage-adapters/conformance`, against `src/fakes/`.
- `src/live/conformance.live.ts`: the same suite over the network, configured by environment variables; run by `pnpm test:live` only, and it fails when it is not configured.
