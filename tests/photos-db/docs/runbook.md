# photos-db-tests: runbook

`pnpm --filter @saas/photos-db-tests test`. A failure in "cross-tenant reads fail" is a tenancy leak: fix the layer, never the test.
