# photos-db: architecture

- `schema.ts`: the control and index tables and their columns. Only listed names reach SQL as identifiers.
- `scope.ts`: `TenantScope` (select, first, count, insert, update, delete, atomically, bucketDelta). Adds `tenant_id = ?` to every statement and refuses a caller-supplied `tenant_id`.
- `resolve.ts`: `resolveTenant`, `createTenant` (picks the shard with the fewest tenants), the shard router (`DB_IDX_00` … `DB_IDX_03`), `controlScope`, `indexScope`, `pingDb`.

Tests: `tests/photos-db` on SQLite, including a deliberate cross-tenant read that must return nothing.
