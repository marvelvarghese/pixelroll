-- Signing the Immich app in (PX-19). PixelRoll signs people in by emailed
-- code, but the app asks for an email and a password, so each member creates
-- an app password for a server in the console (stored as a PBKDF2 hash). The
-- app's "Login with OAuth" goes through a console confirmation that mints a
-- one-time code (stored hashed, five minutes, PKCE-bound when the app sends a
-- challenge). Written idempotently.
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_app_password (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'iap\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL,
  server_id      TEXT NOT NULL REFERENCES immich_server (id),
  user_id        TEXT NOT NULL,
  email          TEXT NOT NULL,
  label          TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  last_used_at   INTEGER
);
CREATE INDEX IF NOT EXISTS immich_app_password_login ON immich_app_password (server_id, email);

CREATE TABLE IF NOT EXISTS immich_oauth_code (
  code_hash       TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  server_id       TEXT NOT NULL REFERENCES immich_server (id),
  user_id         TEXT NOT NULL,
  email           TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT,
  expires_at      INTEGER NOT NULL
);

-- Who a signed-in app user is, per server: written at sign-in, read by
-- /users/me. (A table, not a column on immich_session: an ALTER is not safe
-- to re-run.)
CREATE TABLE IF NOT EXISTS immich_user (
  tenant_id   TEXT NOT NULL,
  server_id   TEXT NOT NULL REFERENCES immich_server (id),
  user_id     TEXT NOT NULL,
  email       TEXT NOT NULL,
  name        TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id)
);
