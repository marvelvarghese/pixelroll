-- Large uploads in progress (large-uploads design §1; PXU-1): whose each is,
-- which library it is for, and what is known about the file. Where the bytes
-- go, and the provider's handle on them, are with the UploadSession Durable
-- Object in storage-hub; nothing here can write to anyone's storage.
--   asset_id        the photo it becomes, chosen when it starts
--   checksum_sha1   as the client announced it; the photo gets the proven one
--   about           name, type, when taken and the like, as JSON
--   state           open → checking → done | failed | cancelled
--   result_id       the photo it became, or the one that was there already
-- Here and not in the index shard, because finishing what a client left
-- behind looks over all tenants.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_upload (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'ups\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  user_id        TEXT NOT NULL,
  library_id     TEXT NOT NULL,
  asset_id       TEXT NOT NULL,
  connection_id  TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL CHECK (size_bytes > 0),
  checksum_sha1  TEXT CHECK (checksum_sha1 IS NULL OR length(checksum_sha1) = 40),
  about          TEXT NOT NULL CHECK (json_valid(about)),
  wanted         INTEGER NOT NULL DEFAULT 1,
  state          TEXT NOT NULL CHECK (state IN ('open', 'checking', 'done', 'failed', 'cancelled')),
  error          TEXT,
  result_id      TEXT,
  expires_at     INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_upload_person ON photos_upload (tenant_id, user_id, state, created_at);
CREATE INDEX IF NOT EXISTS photos_upload_unfinished ON photos_upload (state, updated_at) WHERE state IN ('open', 'checking');
