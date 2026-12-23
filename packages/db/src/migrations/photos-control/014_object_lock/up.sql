-- Whether a connection's bucket has Object Lock (placement design §4; PXP-11),
-- as it said when it was last asked: when a policy that locks is saved, or when
-- the keeper first wants to lock a copy there. No row: not asked yet.
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_connection_lock (
  connection_id  TEXT PRIMARY KEY REFERENCES storage_connection (id),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  object_lock    INTEGER NOT NULL CHECK (object_lock IN (0, 1)),
  asked_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_connection_lock_tenant ON storage_connection_lock (tenant_id);
