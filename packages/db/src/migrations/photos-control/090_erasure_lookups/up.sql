-- What points at a row, found by that row alone (PXN-2), as in the index
-- shards' migration of the same name.
-- Owner: photos bounded context

CREATE INDEX IF NOT EXISTS storage_pool_member_of ON storage_pool_member (connection_id);
CREATE INDEX IF NOT EXISTS storage_connection_probe_of ON storage_connection_probe (connection_id);
CREATE INDEX IF NOT EXISTS immich_server_library_of ON immich_server_library (library_id);
CREATE INDEX IF NOT EXISTS immich_session_of ON immich_session (server_id);
CREATE INDEX IF NOT EXISTS immich_session_device_of ON immich_session_device (server_id);
CREATE INDEX IF NOT EXISTS immich_sync_ack_of ON immich_sync_ack (server_id);
CREATE INDEX IF NOT EXISTS immich_api_key_of ON immich_api_key (server_id);
CREATE INDEX IF NOT EXISTS immich_oauth_code_of ON immich_oauth_code (server_id);
CREATE INDEX IF NOT EXISTS immich_shared_link_of ON immich_shared_link (server_id);
CREATE INDEX IF NOT EXISTS photos_shared_link_asset_tenant ON photos_shared_link_asset (tenant_id);
