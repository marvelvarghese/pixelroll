-- How far each device of a virtual Immich server has kept what sync sent it
-- (immich-server design §1; PXK-9). One row for each type of thing the app
-- acknowledges; `ack` is ours, and means nothing outside the gateway's sync.ts.
-- In the control shard, beside the session it belongs to and ends with.
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_sync_ack (
  session_id  TEXT NOT NULL,
  type        TEXT NOT NULL,
  tenant_id   TEXT NOT NULL,
  server_id   TEXT NOT NULL REFERENCES immich_server (id),
  user_id     TEXT NOT NULL,
  ack         TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, type)
);
CREATE INDEX IF NOT EXISTS immich_sync_ack_server ON immich_sync_ack (tenant_id, server_id, user_id);
