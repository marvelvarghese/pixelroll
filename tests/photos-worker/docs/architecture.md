# photos-worker-tests: architecture

Jest with ts-jest (ESM). The workers' sources are mapped in (`@photos-worker/*`, `@storage-hub-worker/*`); `cloudflare:workers` is replaced by `src/stubs/cloudflare-workers.ts`. Bindings are faked per test.
