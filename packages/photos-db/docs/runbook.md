# photos-db: runbook

A `TenancyError` is a programming error (unknown column, a caller-supplied tenant, an unbound shard), not user input: fix the caller. Adding a table means adding it to `schema.ts` with its migration.
