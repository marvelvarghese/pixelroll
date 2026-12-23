-- Until when a photo is locked (Object Lock; placement design §4; PXP-11). The
-- lock itself is on one copy (photos_replica.locked_until), and copies come and
-- go: one is damaged, or its connection is emptied. A copy made in its place is
-- locked until this same date and not for all of its days again, and not at all
-- once the date has passed.
--
--     pool_id       where a rule locks it. A rule that locks in another pool is
--                   another lock, which somebody agreed to.
--     locked_until  set once, when its first copy there was locked
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS photos_asset_lock (
  asset_id      TEXT NOT NULL,
  pool_id       TEXT NOT NULL,
  tenant_id     TEXT NOT NULL,
  locked_until  INTEGER NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('governance', 'compliance')),
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (asset_id, pool_id)
);
CREATE INDEX IF NOT EXISTS photos_asset_lock_tenant ON photos_asset_lock (tenant_id);
