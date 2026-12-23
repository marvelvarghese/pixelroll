-- What an import's photos belonged to where they came from (import design §1;
-- PXM-3): albums, and words put on photos, which become tags here.
--   ref   what the source calls the set; the same each time it is looked at
--   next  the member it is to go on with; null once all of them are in it
-- Members are written as they are found, before their photos are here, so an
-- import that was cut off still knows what belongs where.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_import_set (
  tenant_id    TEXT NOT NULL,
  import_id    TEXT NOT NULL,
  ref          TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('album', 'tag')),
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  next         TEXT DEFAULT '',
  PRIMARY KEY (tenant_id, import_id, ref)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS photos_import_member (
  tenant_id  TEXT NOT NULL,
  import_id  TEXT NOT NULL,
  set_ref    TEXT NOT NULL,
  item_ref   TEXT NOT NULL,
  PRIMARY KEY (tenant_id, import_id, set_ref, item_ref)
) WITHOUT ROWID;

-- Which album here a source's album became, for each person: run again, an
-- import fills the album it made before.
CREATE TABLE IF NOT EXISTS photos_import_album (
  tenant_id  TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  ref        TEXT NOT NULL,
  album_id   TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id, ref)
) WITHOUT ROWID;
