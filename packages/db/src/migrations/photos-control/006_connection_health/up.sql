-- What a connection's health is made of, and whom to tell (storage-hub design
-- §1, §4; PXH-9). A table of its own beside storage_connection, one row each:
-- it is written on every check, and a new table can be created idempotently
-- where a series of ALTERs could not be resumed.
--   created_by, alert_email  who connected it, and where to write when it needs
--                            them (set from the signed-in person, never typed)
--   breaker_reason           why it is open: auth or unavailable
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_connection_health (
  connection_id   TEXT PRIMARY KEY REFERENCES storage_connection (id),
  tenant_id       TEXT NOT NULL REFERENCES photos_tenant (id),
  created_by      TEXT,
  alert_email     TEXT,
  breaker_reason  TEXT CHECK (breaker_reason IS NULL OR breaker_reason IN ('auth', 'unavailable')),
  tripped_at      INTEGER,
  latency_ms      INTEGER,
  checked_at      INTEGER,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_connection_health_creator ON storage_connection_health (tenant_id, created_by);
