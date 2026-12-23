-- The file index (storage-hub design §1; PXH-11): what each connection holds,
-- kept up to date from the provider's change list, or by listing it again.
-- Rebuildable from the provider at any time.
--
-- It takes the place of storage_file_entry, which knew a file by its path only.
-- Providers know files by an id, two files in one Drive folder can have the
-- same name, and SQLite cannot change a unique rule in place. Nothing ever
-- wrote to the old table; it is left as it is.
--   ref    what the provider needs to reach the file again (a key, a file id)
--   name   where it sits under the connection's root, for people
--   scan   the listing that last saw it; older ones are swept after a listing
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_file (
  tenant_id      TEXT NOT NULL,
  connection_id  TEXT NOT NULL,
  ref            TEXT NOT NULL,
  name           TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  checksum       TEXT,
  checksum_kind  TEXT NOT NULL,
  modified_at    INTEGER,
  scan           INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, connection_id, ref)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS storage_file_name ON storage_file (tenant_id, connection_id, name);
