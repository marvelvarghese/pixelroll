-- Libraries whose photos are encrypted in people's own apps (placement design
-- §4; PXP-13). What is kept here opens nothing without the passphrase, which
-- never reaches the server; `@saas/sdk` (photo-encryption.ts) says how it is made.
--   key_id, key_check  tell the library's key from others
--   kdf                JSON: how the passphrase becomes a key, and its salt
--   wrapped_key        the library's key under that key
--   withdrawn_at       set: the library did not become encrypted after all, because
--                      a photo was added at that moment. The key is kept all the
--                      same: an encrypted photo may have come in just as well
-- A library is encrypted from the start or not at all: the row is made while it
-- has no photos and is never removed.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_library_encryption (
  library_id   TEXT PRIMARY KEY REFERENCES photos_library (id),
  tenant_id    TEXT NOT NULL REFERENCES photos_tenant (id),
  key_id       TEXT NOT NULL,
  key_check    TEXT NOT NULL,
  kdf          TEXT NOT NULL CHECK (json_valid(kdf)),
  wrapped_key  TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  withdrawn_at INTEGER
);
CREATE INDEX IF NOT EXISTS photos_library_encryption_tenant ON photos_library_encryption (tenant_id);
