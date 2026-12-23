-- Copies that are to go once the photo has one somewhere else (placement design
-- §1; PXP-9). Written before anything is copied, so that after a stop it is
-- known which of two copies was the one to go.
--   to_connection_id  where the other one belongs; null: it only has to go,
--                     because no rule puts a copy there any more
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS photos_copy_move (
  replica_id        TEXT PRIMARY KEY,
  tenant_id         TEXT NOT NULL,
  asset_id          TEXT NOT NULL,
  connection_id     TEXT NOT NULL,
  to_connection_id  TEXT,
  rebalance_id      TEXT NOT NULL,
  size_bytes        INTEGER NOT NULL,
  created_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_copy_move_asset ON photos_copy_move (tenant_id, asset_id);
CREATE INDEX IF NOT EXISTS photos_copy_move_rebalance ON photos_copy_move (tenant_id, rebalance_id);
