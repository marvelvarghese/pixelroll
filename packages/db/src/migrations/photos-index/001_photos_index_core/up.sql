-- Photos index shard (design §1.2, §1.5): DB_IDX_00 … DB_IDX_nn. One tenant's
-- index lives in one shard. Assets, their copies and derived files, albums,
-- the native change feed, device sync cursors and the storage file index.
-- Every row carries tenant_id; queries are scoped by it in the repository
-- layer (PX-10). Ids are <prefix>_<ULID>; timestamps are epoch milliseconds.
-- Written idempotently: D1 applies a migration statement by statement.
-- Owner: photos and storage bounded contexts

CREATE TABLE IF NOT EXISTS photos_asset (
  id              TEXT PRIMARY KEY CHECK (id LIKE 'ast\_%' ESCAPE '\'),
  tenant_id       TEXT NOT NULL,
  library_id      TEXT NOT NULL,
  owner_id        TEXT NOT NULL,
  checksum_sha1   TEXT NOT NULL CHECK (length(checksum_sha1) = 40),
  kind            TEXT NOT NULL CHECK (kind IN ('image', 'video', 'raw', 'live')),
  mime            TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL CHECK (size_bytes >= 0),
  original_name   TEXT,
  taken_at        INTEGER NOT NULL,
  tz              TEXT,
  width           INTEGER,
  height          INTEGER,
  duration_ms     INTEGER,
  exif            TEXT CHECK (exif IS NULL OR json_valid(exif)),
  geo_lat         REAL CHECK (geo_lat IS NULL OR geo_lat BETWEEN -90 AND 90),
  geo_lon         REAL CHECK (geo_lon IS NULL OR geo_lon BETWEEN -180 AND 180),
  favourite       INTEGER NOT NULL DEFAULT 0 CHECK (favourite IN (0, 1)),
  archived        INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  trashed_at      INTEGER,
  visibility      TEXT NOT NULL DEFAULT 'timeline' CHECK (visibility IN ('timeline', 'archive', 'hidden', 'locked')),
  replica_state   TEXT NOT NULL DEFAULT 'under' CHECK (replica_state IN ('ok', 'under', 'last_copy', 'lost')),
  pipeline_state  TEXT NOT NULL DEFAULT 'pending' CHECK (pipeline_state IN ('pending', 'running', 'done', 'failed')),
  device_asset_id TEXT,
  device_id       TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS photos_asset_checksum ON photos_asset (library_id, checksum_sha1);
-- The timeline: one library, newest first, trash excluded (PX-7 measured it).
CREATE INDEX IF NOT EXISTS photos_asset_timeline ON photos_asset (tenant_id, library_id, trashed_at, taken_at DESC, id);
CREATE INDEX IF NOT EXISTS photos_asset_replica_state ON photos_asset (tenant_id, replica_state) WHERE replica_state <> 'ok';
CREATE INDEX IF NOT EXISTS photos_asset_device ON photos_asset (tenant_id, owner_id, device_id, device_asset_id);

-- Per-library month buckets, kept by the repository with each asset change,
-- so the timeline's first call is a read, not a GROUP BY (PX-7: 214 ms p50 at 200k).
CREATE TABLE IF NOT EXISTS photos_bucket_count (
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  bucket      TEXT NOT NULL CHECK (bucket GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  n           INTEGER NOT NULL CHECK (n >= 0),
  PRIMARY KEY (library_id, bucket)
);

CREATE TABLE IF NOT EXISTS photos_derivative (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'drv\_%' ESCAPE '\'),
  tenant_id   TEXT NOT NULL,
  asset_id    TEXT NOT NULL REFERENCES photos_asset (id),
  kind        TEXT NOT NULL CHECK (kind IN ('thumb', 'preview', 'video_preview', 'ocr_text', 'caption')),
  model_id    TEXT,
  mime        TEXT,
  width       INTEGER,
  height      INTEGER,
  size_bytes  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_derivative_asset ON photos_derivative (tenant_id, asset_id, kind);

-- One stored copy of an asset or a derivative on one connection.
CREATE TABLE IF NOT EXISTS photos_replica (
  id                 TEXT PRIMARY KEY CHECK (id LIKE 'rep\_%' ESCAPE '\'),
  tenant_id          TEXT NOT NULL,
  asset_id           TEXT REFERENCES photos_asset (id),
  derivative_id      TEXT REFERENCES photos_derivative (id),
  connection_id      TEXT NOT NULL,
  path               TEXT NOT NULL,
  provider_checksum  TEXT,
  checksum_kind      TEXT NOT NULL CHECK (checksum_kind IN ('md5', 'content_hash', 'quickxor', 'etag', 'sha256')),
  sha256             TEXT,
  size_bytes         INTEGER NOT NULL CHECK (size_bytes >= 0),
  state              TEXT NOT NULL DEFAULT 'pending'
                     CHECK (state IN ('pending', 'ok', 'suspect', 'missing', 'draining', 'trashed')),
  locked_until       INTEGER,
  shard_index        INTEGER,
  encrypted          INTEGER NOT NULL DEFAULT 0 CHECK (encrypted IN (0, 1)),
  verified_at        INTEGER,
  created_at         INTEGER NOT NULL,
  CHECK ((asset_id IS NULL) <> (derivative_id IS NULL))
);
CREATE INDEX IF NOT EXISTS photos_replica_asset ON photos_replica (tenant_id, asset_id);
CREATE INDEX IF NOT EXISTS photos_replica_derivative ON photos_replica (tenant_id, derivative_id);
CREATE INDEX IF NOT EXISTS photos_replica_connection ON photos_replica (tenant_id, connection_id, state);
CREATE INDEX IF NOT EXISTS photos_replica_scrub ON photos_replica (tenant_id, verified_at);

CREATE TABLE IF NOT EXISTS photos_album (
  id              TEXT PRIMARY KEY CHECK (id LIKE 'alb\_%' ESCAPE '\'),
  tenant_id       TEXT NOT NULL,
  owner_id        TEXT NOT NULL,
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 500),
  description     TEXT NOT NULL DEFAULT '',
  cover_asset_id  TEXT,
  shared          INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_album_owner ON photos_album (tenant_id, owner_id);

CREATE TABLE IF NOT EXISTS photos_album_asset (
  tenant_id  TEXT NOT NULL,
  album_id   TEXT NOT NULL REFERENCES photos_album (id),
  asset_id   TEXT NOT NULL REFERENCES photos_asset (id),
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (album_id, asset_id)
);
CREATE INDEX IF NOT EXISTS photos_album_asset_asset ON photos_album_asset (tenant_id, asset_id);

-- The native change feed: one ordered stream per tenant. `seq` orders it
-- (SQLite rowid, monotonic); clients and the Immich gateway page by seq.
CREATE TABLE IF NOT EXISTS photos_change (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL UNIQUE CHECK (id LIKE 'chg\_%' ESCAPE '\'),
  tenant_id   TEXT NOT NULL,
  library_id  TEXT,
  entity      TEXT NOT NULL CHECK (entity IN ('asset', 'album', 'album_asset', 'replica', 'derivative', 'library', 'user')),
  entity_id   TEXT NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_change_feed ON photos_change (tenant_id, seq);

-- Where each device is in the feed, per stream type (the Immich gateway keeps
-- one row per type; native clients use type 'all').
CREATE TABLE IF NOT EXISTS photos_device_cursor (
  tenant_id    TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  device_id    TEXT NOT NULL,
  stream_type  TEXT NOT NULL DEFAULT 'all',
  cursor       INTEGER NOT NULL DEFAULT 0,
  acked_at     INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id, device_id, stream_type)
);

-- The file index: what each connection holds, as last scanned. Rebuildable by
-- rescanning (the "store no files" promise).
CREATE TABLE IF NOT EXISTS storage_file_entry (
  id                 TEXT PRIMARY KEY CHECK (id LIKE 'fil\_%' ESCAPE '\'),
  tenant_id          TEXT NOT NULL,
  connection_id      TEXT NOT NULL,
  path               TEXT NOT NULL,
  size               INTEGER NOT NULL,
  provider_checksum  TEXT,
  mtime              INTEGER,
  seen_at            INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS storage_file_entry_path ON storage_file_entry (connection_id, path);
CREATE INDEX IF NOT EXISTS storage_file_entry_seen ON storage_file_entry (tenant_id, connection_id, seen_at);

-- The PX-7 sizing spike's table goes with PX1.
DROP TABLE IF EXISTS spike_asset;
