-- What was done to a photo's picture, kept beside its original (pixelroll-editing
-- design §2; PXE-2), one row per edited photo. The original stays as it is.
--   picture_id  the picture made from it: a file of its own, hidden behind the
--               photo as the moving half of a live photo is
--   settings    the edit, in the format of packages/contracts/src/photo-edits.ts
--   revision    goes up with each edit; whoever saves names the one they saw
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_picture_edit (
  asset_id    TEXT PRIMARY KEY REFERENCES photos_asset (id),
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  picture_id  TEXT NOT NULL,
  settings    TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  updated_by  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_picture_edit_picture ON photos_picture_edit (tenant_id, picture_id);
