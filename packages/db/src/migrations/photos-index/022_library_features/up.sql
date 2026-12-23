-- What a person does with their photos (photos-api design §1; PXA-9 to
-- PXA-12): tags, stacks, memories they kept, where a photo was taken, its
-- folder, what they changed about it by hand, and files still to be deleted.
-- Tables of their own beside photos_asset: a new table can be created
-- idempotently where a series of ALTERs could not be resumed.
-- Owner: photos bounded context

-- A person's tag. Its name is its whole path, "Places/Nepal".
CREATE TABLE IF NOT EXISTS photos_tag (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'tag\_%' ESCAPE '\'),
  tenant_id   TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 500),
  color       TEXT CHECK (color IS NULL OR color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS photos_tag_name ON photos_tag (tenant_id, owner_id, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS photos_asset_tag (
  tenant_id  TEXT NOT NULL,
  tag_id     TEXT NOT NULL REFERENCES photos_tag (id),
  asset_id   TEXT NOT NULL REFERENCES photos_asset (id),
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (tag_id, asset_id)
);
CREATE INDEX IF NOT EXISTS photos_asset_tag_asset ON photos_asset_tag (tenant_id, asset_id);

-- Photos that belong together: a burst, or a RAW and its JPEG. One stands for all.
CREATE TABLE IF NOT EXISTS photos_stack (
  id                TEXT PRIMARY KEY CHECK (id LIKE 'stk\_%' ESCAPE '\'),
  tenant_id         TEXT NOT NULL,
  owner_id          TEXT NOT NULL,
  primary_asset_id  TEXT NOT NULL REFERENCES photos_asset (id),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_stack_owner ON photos_stack (tenant_id, owner_id);

-- A photo is in one stack at most.
CREATE TABLE IF NOT EXISTS photos_stack_asset (
  asset_id   TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id  TEXT NOT NULL,
  stack_id   TEXT NOT NULL REFERENCES photos_stack (id)
);
CREATE INDEX IF NOT EXISTS photos_stack_asset_stack ON photos_stack_asset (tenant_id, stack_id);

-- "On this day" is worked out when asked for. This keeps what a person said
-- about one: day is the day remembered, "2019-12-23".
CREATE TABLE IF NOT EXISTS photos_memory (
  tenant_id   TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  day         TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  saved       INTEGER NOT NULL DEFAULT 0 CHECK (saved IN (0, 1)),
  hidden      INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  seen_at     INTEGER,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, day)
);

-- The nearest town to where a photo was taken.
CREATE TABLE IF NOT EXISTS photos_asset_place (
  asset_id    TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  city        TEXT NOT NULL,
  state       TEXT,
  country     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_asset_place_name ON photos_asset_place (tenant_id, library_id, country, city);
CREATE INDEX IF NOT EXISTS photos_asset_geo ON photos_asset (tenant_id, library_id, geo_lat, geo_lon) WHERE geo_lat IS NOT NULL;

-- The folder a photo came from, or the month it was filed under.
CREATE TABLE IF NOT EXISTS photos_asset_folder (
  asset_id    TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  folder      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_asset_folder_path ON photos_asset_folder (tenant_id, library_id, folder);

-- What a person changed by hand, over what the file says: kept apart so that
-- reading the file again does not undo it.
CREATE TABLE IF NOT EXISTS photos_asset_edit (
  asset_id    TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id   TEXT NOT NULL,
  edits       TEXT NOT NULL CHECK (json_valid(edits)),
  updated_by  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- Files of deleted photos that are still on the user's storage. The photo is
-- gone at once; its files follow, and a provider that is down is asked again.
CREATE TABLE IF NOT EXISTS photos_file_delete (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'fdl\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL,
  connection_id  TEXT NOT NULL,
  path           TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  not_before     INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_file_delete_due ON photos_file_delete (tenant_id, not_before);

-- The trash, oldest first, for emptying it after its time.
CREATE INDEX IF NOT EXISTS photos_asset_trash ON photos_asset (tenant_id, trashed_at) WHERE trashed_at IS NOT NULL;
