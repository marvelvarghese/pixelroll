# photos-db-tests

The photos tenancy layer's test lane: scoped queries over real SQLite (`node:sqlite` behind a D1 shim), with the photos migrations applied. It includes a deliberate cross-tenant read that must return nothing. Run on `dev`.
