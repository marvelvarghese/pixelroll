# photos-db-tests: architecture

`src/d1-sqlite.ts` is a D1Database over `node:sqlite` with the photos manifests applied; `src/tenancy.test.ts` drives `@saas/photos-db` against it.
