-- What points at a row, found by that row alone (PXN-2).
-- When a row is deleted, D1 looks for rows of other tables that point at it, and
-- only by the column that does. The indexes begin with the tenant, so without
-- these it reads the whole table for each row that is deleted.
-- Owner: photos bounded context

CREATE INDEX IF NOT EXISTS photos_derivative_of ON photos_derivative (asset_id);
CREATE INDEX IF NOT EXISTS photos_replica_of_asset ON photos_replica (asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS photos_replica_of_derivative ON photos_replica (derivative_id) WHERE derivative_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS photos_album_asset_of ON photos_album_asset (asset_id);
CREATE INDEX IF NOT EXISTS photos_activity_of_asset ON photos_activity (asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS photos_activity_of_album ON photos_activity (album_id);
CREATE INDEX IF NOT EXISTS photos_asset_tag_of ON photos_asset_tag (asset_id);
CREATE INDEX IF NOT EXISTS photos_stack_of ON photos_stack (primary_asset_id);
CREATE INDEX IF NOT EXISTS photos_stack_asset_of ON photos_stack_asset (stack_id);
-- As many rows as photos, and no other way to those of one tenant.
CREATE INDEX IF NOT EXISTS photos_asset_media_tenant ON photos_asset_media (tenant_id);
