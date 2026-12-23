-- Going over all of a tenant's photos, or all their copies, a page at a time
-- (PXP-6, PXP-15): by id, within the tenant. Without these a page reads past
-- every other tenant's rows in the shard.
-- Owner: storage bounded context

CREATE INDEX IF NOT EXISTS photos_replica_page ON photos_replica (tenant_id, id);
CREATE INDEX IF NOT EXISTS photos_asset_page ON photos_asset (tenant_id, id);
