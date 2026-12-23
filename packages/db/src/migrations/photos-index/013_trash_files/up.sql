-- Files of photos that were deleted for good (placement design §1; PXP-10):
-- each is moved to the trash folder of the connection it is on, and deleted
-- there when the connection's retention has passed. Written in the batch that
-- deletes the photo, so a file is never forgotten.
--   path               where it is now; it changes with the move on a provider
--                      that knows files by their name
--   name               what the photo was called, for people who look in the folder
--   provider_checksum  what the provider said of it; null: not known, as of a
--                      damaged copy
--   state              waiting: still where it was; kept: in the trash folder,
--                      or left in place where the provider cannot move it
--   deleted_at         when the photo was deleted, from which the retention
--                      counts; 0: whoever owns the connection emptied its trash
--   locked_until       its Object Lock: the provider will not delete it before
--   not_before         a connection that did not answer is asked again then
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS photos_trash_file (
  id                 TEXT PRIMARY KEY CHECK (id LIKE 'bin\_%' ESCAPE '\'),
  tenant_id          TEXT NOT NULL,
  connection_id      TEXT NOT NULL,
  path               TEXT NOT NULL,
  name               TEXT NOT NULL,
  size_bytes         INTEGER NOT NULL,
  provider_checksum  TEXT,
  state              TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'kept')),
  deleted_at         INTEGER NOT NULL,
  locked_until       INTEGER,
  attempts           INTEGER NOT NULL DEFAULT 0,
  error              TEXT,
  not_before         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS photos_trash_file_waiting ON photos_trash_file (tenant_id, state, not_before);
CREATE INDEX IF NOT EXISTS photos_trash_file_due ON photos_trash_file (tenant_id, connection_id, deleted_at);
