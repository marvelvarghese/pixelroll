-- The files in the archives of a Google Takeout (import design §4; PXM-4), as
-- the archives list them. A photo, its sidecar and its album can each be in
-- another archive, so all lists are read before anything is put together.
-- Deleted once they have been.
--   part_of which export: a folder can hold those of several people, or of one
--           account from different days, and their files have the same names
--   dir     the folder in the export, without what every one starts with
--   zip     which archive, by its number in the import
--   at      where in it the file's own header is
--   method  0 as it is, 8 deflated, -1 encrypted
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_import_file (
  tenant_id  TEXT NOT NULL,
  import_id  TEXT NOT NULL,
  part_of    TEXT NOT NULL,
  dir        TEXT NOT NULL,
  name       TEXT NOT NULL,
  zip        INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  packed     INTEGER NOT NULL,
  size       INTEGER NOT NULL,
  method     INTEGER NOT NULL,
  crc        INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, import_id, part_of, dir, name, zip, at)
) WITHOUT ROWID;
