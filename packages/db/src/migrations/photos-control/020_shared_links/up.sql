-- Shared links (photos-api design §1; PXA-7): an album, or some photos, for
-- anyone who has the link. Here and not in the index shard, because a
-- visitor's request has only the key, and the key finds the tenant.
--   key_hash       SHA-256 of the key; the key itself is shown once
--   password_hash  PBKDF2, when the link has a password
--   show_metadata  names and dates, and what the files themselves say: place,
--                  camera. Without it no original leaves, so no download either
--   uploads        how many files visitors have added, against a limit
--   misses         wrong passwords in a row, and until when to refuse more
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_shared_link (
  id              TEXT PRIMARY KEY CHECK (id LIKE 'shl\_%' ESCAPE '\'),
  tenant_id       TEXT NOT NULL REFERENCES photos_tenant (id),
  owner_id        TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('album', 'individual')),
  album_id        TEXT,
  key_hash        TEXT NOT NULL UNIQUE,
  password_hash   TEXT,
  description     TEXT,
  allow_upload    INTEGER NOT NULL DEFAULT 0 CHECK (allow_upload IN (0, 1)),
  allow_download  INTEGER NOT NULL DEFAULT 0 CHECK (allow_download IN (0, 1)),
  show_metadata   INTEGER NOT NULL DEFAULT 0 CHECK (show_metadata IN (0, 1)),
  uploads         INTEGER NOT NULL DEFAULT 0,
  misses          INTEGER NOT NULL DEFAULT 0,
  refuse_until    INTEGER,
  expires_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK ((kind = 'album') = (album_id IS NOT NULL)),
  CHECK (allow_download = 0 OR show_metadata = 1)
);
CREATE INDEX IF NOT EXISTS photos_shared_link_owner ON photos_shared_link (tenant_id, owner_id, id);
CREATE INDEX IF NOT EXISTS photos_shared_link_album ON photos_shared_link (tenant_id, album_id) WHERE album_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS photos_shared_link_asset (
  link_id    TEXT NOT NULL REFERENCES photos_shared_link (id),
  tenant_id  TEXT NOT NULL,
  asset_id   TEXT NOT NULL,
  PRIMARY KEY (link_id, asset_id)
);
