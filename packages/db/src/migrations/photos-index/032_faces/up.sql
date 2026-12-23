-- Faces and people (ai-integrations design §1; PXI-9, PXI-10). A face is a box
-- in a photo's preview and its embedding, as 8-bit numbers in base64: about 700
-- bytes for 512 dimensions. There is no vector index: a library's faces are
-- compared exactly, in memory, by its PeopleIndex Durable Object, which reads
-- them by `seq`. `placed` is 0 while a face waits to be compared; `by_user` is
-- 1 when a person decided whose face it is, which clustering never changes.
-- `name_key` is the name as it is searched: lower case, no accents.
-- No foreign key: deleting a photo must not wait for this table.
-- Written idempotently.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_face (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  id            TEXT NOT NULL UNIQUE CHECK (id LIKE 'fac\_%' ESCAPE '\'),
  tenant_id     TEXT NOT NULL,
  library_id    TEXT NOT NULL,
  asset_id      TEXT NOT NULL,
  model_id      TEXT NOT NULL,
  image_width   INTEGER NOT NULL CHECK (image_width > 0),
  image_height  INTEGER NOT NULL CHECK (image_height > 0),
  x1            INTEGER NOT NULL,
  y1            INTEGER NOT NULL,
  x2            INTEGER NOT NULL,
  y2            INTEGER NOT NULL,
  score         REAL NOT NULL,
  embedding     TEXT NOT NULL,
  person_id     TEXT,
  placed        INTEGER NOT NULL DEFAULT 0 CHECK (placed IN (0, 1)),
  by_user       INTEGER NOT NULL DEFAULT 0 CHECK (by_user IN (0, 1)),
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_face_asset ON photos_face (tenant_id, asset_id);
CREATE INDEX IF NOT EXISTS photos_face_library ON photos_face (tenant_id, library_id, seq);
CREATE INDEX IF NOT EXISTS photos_face_waiting ON photos_face (tenant_id, library_id, seq) WHERE placed = 0;
CREATE INDEX IF NOT EXISTS photos_face_person ON photos_face (tenant_id, person_id) WHERE person_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS photos_person (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'per\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL,
  library_id     TEXT NOT NULL,
  name           TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 200),
  name_key       TEXT NOT NULL DEFAULT '',
  birth_date     TEXT CHECK (birth_date IS NULL OR birth_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  hidden         INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  favourite      INTEGER NOT NULL DEFAULT 0 CHECK (favourite IN (0, 1)),
  color          TEXT,
  cover_face_id  TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_person_library ON photos_person (tenant_id, library_id);

-- What changed about people and faces, for devices that sync. One row per
-- person or face: a new change takes the place of the one before, under a new
-- `seq`. (photos_change cannot name these: its check is fixed.)
CREATE TABLE IF NOT EXISTS photos_people_change (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  entity      TEXT NOT NULL CHECK (entity IN ('person', 'face')),
  entity_id   TEXT NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  at          INTEGER NOT NULL,
  UNIQUE (tenant_id, entity, entity_id)
);
CREATE INDEX IF NOT EXISTS photos_people_change_feed ON photos_people_change (tenant_id, library_id, seq);
