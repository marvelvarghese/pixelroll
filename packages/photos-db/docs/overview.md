# photos-db

The photos tenancy layer (design §1.5). D1 has no row-level security, so tenancy is enforced in code: every query on a photos shard goes through `TenantScope`, which binds `tenant_id` from a `TenantContext` that only `resolveTenant`/`createTenant` can make. The photos workers forbid raw D1 calls by lint rule.

## Depended on by

- **photos-worker**, **storage-hub-worker**
