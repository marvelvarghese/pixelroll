-- Bringing photos in from where they already are (import design §1; PXM-1).
--
-- photos_adopted_file: files on a connection that are photos here and belong to
--   the person, who put them there. PixelRoll counts such a file as a copy and
--   never deletes, moves, overwrites or locks it. A row stays when its photo is
--   deleted: work that was already under way still finds it.
--     path   as in photos_replica: what the provider needs to reach the file
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_adopted_file (
  tenant_id      TEXT NOT NULL,
  connection_id  TEXT NOT NULL,
  path           TEXT NOT NULL,
  asset_id       TEXT NOT NULL,
  import_id      TEXT NOT NULL,
  adopted_at     INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, connection_id, path)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS photos_adopted_file_asset ON photos_adopted_file (tenant_id, asset_id);

-- One import: from where, into which library, for whom, and how far it is.
--   source   JSON: a connection and a folder, an address; never a key or token
--   options  JSON: what the person chose
--   phase    find: what there is; take: the photos; undo: taking them back
--   cursor   JSON: where the phase goes on, and what it counted on the way
--   run      which Workflow instance may work on it: a newer one ends an older
--   problem  why it stopped or waits, as a code
--   credential_ref  where integrations-worker keeps the source's key while it is
--            needed; the key itself is never here
CREATE TABLE IF NOT EXISTS photos_import (
  id           TEXT PRIMARY KEY CHECK (id LIKE 'imp\_%' ESCAPE '\'),
  tenant_id    TEXT NOT NULL,
  library_id   TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('folder', 'immich', 'takeout', 'picker')),
  source       TEXT NOT NULL CHECK (json_valid(source)),
  options      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options)),
  state        TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed', 'cancelled', 'undoing', 'undone')),
  phase        TEXT NOT NULL,
  cursor       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(cursor)),
  run          INTEGER NOT NULL DEFAULT 1,
  waits        INTEGER NOT NULL DEFAULT 0,
  problem      TEXT,
  credential_ref  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  finished_at  INTEGER
);
CREATE INDEX IF NOT EXISTS photos_import_mine ON photos_import (tenant_id, user_id, created_at);
CREATE INDEX IF NOT EXISTS photos_import_state ON photos_import (tenant_id, state, updated_at);

-- What an import found, one row for each photo or video, and what became of it.
--   ref      what the source calls it; the same each time it is looked at
--   reason   why it was not added
--   detail   JSON: what the source said about it that its file does not
--   upload_id  the upload a large file is sent in, while that is under way
CREATE TABLE IF NOT EXISTS photos_import_item (
  tenant_id   TEXT NOT NULL,
  import_id   TEXT NOT NULL,
  ref         TEXT NOT NULL,
  name        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('pending', 'added', 'duplicate', 'skipped', 'failed', 'undone')),
  reason      TEXT,
  asset_id    TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  detail      TEXT CHECK (detail IS NULL OR json_valid(detail)),
  upload_id   TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, import_id, ref)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS photos_import_item_state ON photos_import_item (tenant_id, import_id, state, ref);
