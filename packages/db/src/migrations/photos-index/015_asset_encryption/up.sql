-- Photos whose files are encrypted (placement design §4; PXP-13), one row each.
--   key_id       the library's key they are encrypted with
--   file_id      is in the header of each of the photo's files, so that one
--                photo's thumbnail cannot be passed off as another's
--   plain_bytes  the file's size before it was encrypted
--   metadata     base64: its name, type, camera and place, encrypted. The server
--                cannot read it.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_asset_encryption (
  asset_id     TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id    TEXT NOT NULL,
  library_id   TEXT NOT NULL,
  key_id       TEXT NOT NULL,
  file_id      TEXT NOT NULL,
  plain_bytes  INTEGER NOT NULL,
  metadata     TEXT
);
CREATE INDEX IF NOT EXISTS photos_asset_encryption_library ON photos_asset_encryption (tenant_id, library_id);
