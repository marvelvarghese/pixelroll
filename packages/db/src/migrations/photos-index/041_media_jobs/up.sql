-- Videos too large for Cloudflare's own services, waiting for something with
-- ffmpeg (large-uploads design §4; PXU-9). A home agent claims one for a while,
-- and only who holds the lease may hand in what it made. A row goes when the
-- work is done.
--   lease        a random token, new with every claim
--   lease_until  after this another may claim it
--   reason       why the last try failed
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_media_job (
  asset_id     TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id    TEXT NOT NULL,
  library_id   TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('pending', 'running', 'failed')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  reason       TEXT,
  lease        TEXT,
  lease_until  INTEGER,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_media_job_queue ON photos_media_job (tenant_id, state, updated_at);
