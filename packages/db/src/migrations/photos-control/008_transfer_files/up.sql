-- What a transfer moves (storage-hub design §2; PXH-12): one row beside each
-- storage_transfer row, which is the queue. A table of its own, because a new
-- table can be created idempotently where a series of ALTERs could not be resumed.
--   source_ref, source_name   the file, as its provider knows it and for people
--   target_name               the key it gets on the other connection
--   began                     1 once the name was free and writing started, so a
--                             file found there on a second try is our own
--   target_ref … verified_by  the proven copy
--   not_before                a failed try waits until then
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_transfer_file (
  transfer_id    TEXT PRIMARY KEY REFERENCES storage_transfer (id),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  source_ref     TEXT NOT NULL,
  source_name    TEXT NOT NULL,
  target_name    TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL CHECK (size_bytes >= 0),
  began          INTEGER NOT NULL DEFAULT 0 CHECK (began IN (0, 1)),
  target_ref     TEXT,
  checksum       TEXT,
  checksum_kind  TEXT,
  sha256         TEXT,
  verified_by    TEXT CHECK (verified_by IS NULL OR verified_by IN ('provider', 'reading')),
  not_before     INTEGER NOT NULL DEFAULT 0,
  finished_at    INTEGER,
  created_by     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_transfer_file_tenant ON storage_transfer_file (tenant_id);
CREATE INDEX IF NOT EXISTS storage_transfer_recent ON storage_transfer (tenant_id, created_at);
