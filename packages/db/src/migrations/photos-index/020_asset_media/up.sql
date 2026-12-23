-- What the asset pipeline made of a file (photos-api design §4; PXA-3 to
-- PXA-5), one row per asset, written when the pipeline finishes or gives up. A
-- table of its own beside photos_asset: a new table can be created
-- idempotently where a series of ALTERs could not be resumed.
--   still           ready: there is a thumbnail; icon: there never will be one
--   playback        a video plays from its preview, or from the original
--   content_id      Apple's id, the same in a Live Photo's still and its video
--   motion_asset_id the still's video, a file of its own, or
--   motion_offset   where the video is inside the still's own file
--   reason          why there is an icon
--
-- And the work not done yet on an asset, one row per kind of work: written
-- with the asset, deleted when the work is finished, so the table is as long as
-- the queue. kind is 'pipeline' here; other work on assets adds its own.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_asset_media (
  asset_id         TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id        TEXT NOT NULL,
  library_id       TEXT NOT NULL,
  still            TEXT CHECK (still IS NULL OR still IN ('ready', 'icon')),
  playback         TEXT CHECK (playback IS NULL OR playback IN ('preview', 'original')),
  content_id       TEXT,
  motion_asset_id  TEXT,
  motion_offset    INTEGER,
  motion_length    INTEGER,
  reason           TEXT,
  processed_at     INTEGER
);
CREATE INDEX IF NOT EXISTS photos_asset_media_content ON photos_asset_media (tenant_id, library_id, content_id) WHERE content_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS photos_asset_media_motion ON photos_asset_media (tenant_id, motion_asset_id) WHERE motion_asset_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS photos_job (
  tenant_id   TEXT NOT NULL,
  asset_id    TEXT NOT NULL REFERENCES photos_asset (id),
  kind        TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('pending', 'running', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  reason      TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (asset_id, kind)
);
CREATE INDEX IF NOT EXISTS photos_job_queue ON photos_job (tenant_id, library_id, kind, state, updated_at);
