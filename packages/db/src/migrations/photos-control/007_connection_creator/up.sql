-- The limit on connections per person counts across workspaces (storage-hub
-- design §1; PXH-10), so it needs an index that does not start with the tenant.
-- Owner: storage bounded context

CREATE INDEX IF NOT EXISTS storage_connection_health_person ON storage_connection_health (created_by);
