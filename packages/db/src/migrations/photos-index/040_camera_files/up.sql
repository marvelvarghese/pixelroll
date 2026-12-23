-- What was done with each file of a camera folder (large-uploads design §3;
-- PXU-8), so that none is fetched twice. Beside storage_file, which it is
-- compared with.
--   version    the file's size and checksum or time: a changed file is a new one
--   upload_id  the upload it became; null for a file that is not a photo or video
--   retry_at   when to look again at one that failed; null once it is settled
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_camera_file (
  tenant_id  TEXT NOT NULL,
  folder_id  TEXT NOT NULL,
  ref        TEXT NOT NULL,
  version    TEXT NOT NULL,
  upload_id  TEXT,
  attempts   INTEGER NOT NULL DEFAULT 1,
  retry_at   INTEGER,
  at         INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, folder_id, ref)
) WITHOUT ROWID;
