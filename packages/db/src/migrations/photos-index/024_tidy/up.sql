-- What a person said when they tidied up (pixelroll-on-the-phone design §1 and
-- §2; PXF-5). What can go, and which photos are a journey, is worked out when
-- asked for; only the answers are kept, so that nobody is asked twice.
--   photos_tidy_keep    a photo they looked at and keep
--   photos_trip_answer  days of a journey they made an album of, or want none of.
--                       Days since 1970, as the cameras' clocks had them
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_tidy_keep (
  tenant_id   TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  asset_id    TEXT NOT NULL REFERENCES photos_asset (id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, asset_id)
);
CREATE INDEX IF NOT EXISTS photos_tidy_keep_asset ON photos_tidy_keep (asset_id);

CREATE TABLE IF NOT EXISTS photos_trip_answer (
  tenant_id   TEXT NOT NULL,
  owner_id    TEXT NOT NULL,
  first_day   INTEGER NOT NULL,
  last_day    INTEGER NOT NULL CHECK (last_day >= first_day),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, owner_id, first_day, last_day)
);
