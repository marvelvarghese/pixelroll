-- The repair queue (placement design §1; PXP-5, PXP-7, PXP-15): one row for
-- each photo that has not got the copies it should have, gone when it has. Also
-- how a change to a photo asks for it to be looked at (reason 'check').
--   risk        lower is more urgent (packages/placement, riskOf)
--   held        whole copies it has; missing: how many more it should have
--   reason      why it is here, for people
--   not_before  a photo that cannot be helped now is looked at again then
-- Without a reference to photos_asset: a photo can be deleted while it is
-- being looked at, and its row here is then dropped by whoever finds it.
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS photos_repair (
  asset_id    TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  risk        INTEGER NOT NULL DEFAULT 0,
  held        INTEGER NOT NULL DEFAULT 0,
  missing     INTEGER NOT NULL DEFAULT 0,
  reason      TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  not_before  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_repair_queue ON photos_repair (tenant_id, risk, asset_id);
CREATE INDEX IF NOT EXISTS photos_repair_due ON photos_repair (tenant_id, not_before);
