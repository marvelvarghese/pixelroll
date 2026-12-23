-- What is known of a device signed in to a virtual Immich server, beside its
-- session (immich-server design §1; PXK-2). A table of its own, because an
-- ALTER is not safe to run again.
--   os, app_version  as the app says
--   parent_id        the session that made this one, which ends with it
--   expires_at       null for a session that stays until it is ended
--   resync           the app is to throw its copy away and read everything again
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_session_device (
  session_id   TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  server_id    TEXT NOT NULL REFERENCES immich_server (id),
  user_id      TEXT NOT NULL,
  os           TEXT,
  app_version  TEXT,
  parent_id    TEXT,
  expires_at   INTEGER,
  resync       INTEGER NOT NULL DEFAULT 0 CHECK (resync IN (0, 1))
);
CREATE INDEX IF NOT EXISTS immich_session_device_server ON immich_session_device (tenant_id, server_id, user_id);
