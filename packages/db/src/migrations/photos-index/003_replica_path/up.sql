-- Which photo a file on a connection is a copy of: a transfer asks before it
-- moves the file (PXH-12).
-- Owner: storage bounded context

CREATE INDEX IF NOT EXISTS photos_replica_path ON photos_replica (tenant_id, connection_id, path);
