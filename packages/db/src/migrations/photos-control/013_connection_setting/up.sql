-- What the owner of a connection set for it, beside storage_connection (a new
-- table can be created idempotently where an ALTER could not be resumed).
--   trash_days  how long the file of a deleted photo stays in the connection's
--               trash folder before it is deleted there too (placement design
--               §1; PXP-10); 0: it is deleted at once. No row: 7.
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_connection_setting (
  connection_id  TEXT PRIMARY KEY REFERENCES storage_connection (id),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  trash_days     INTEGER NOT NULL DEFAULT 7 CHECK (trash_days BETWEEN 0 AND 90),
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_connection_setting_tenant ON storage_connection_setting (tenant_id);
