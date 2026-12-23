-- Camera folders (large-uploads design §3; PXU-8): a folder on a connection
-- that something else fills with a phone's videos (OneDrive, Dropbox or
-- Nextcloud camera upload). Large files that appear in it become photos of the
-- person who named it, in the library they chose.
--   folder      its path under the connection's root, ending in a slash
--   state       on | stopped, and why, when the person may no longer do this
--   checked_at  when it was last looked through
-- Here and not in the index shard, because the sweep looks over all tenants.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_camera_folder (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'cam\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  user_id        TEXT NOT NULL,
  library_id     TEXT NOT NULL,
  connection_id  TEXT NOT NULL,
  folder         TEXT NOT NULL CHECK (length(folder) > 1),
  state          TEXT NOT NULL CHECK (state IN ('on', 'stopped')),
  reason         TEXT,
  checked_at     INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS photos_camera_folder_once ON photos_camera_folder (tenant_id, connection_id, folder, library_id);
CREATE INDEX IF NOT EXISTS photos_camera_folder_due ON photos_camera_folder (state, checked_at);
