-- Virtual Immich servers (immich-server design §1, PX-17): an add-on over the
-- core. A server is a hostname, the libraries the app sees and the members
-- who can sign in. It holds no photos: deleting one deletes these rows only.
-- Session tokens and API keys are stored hashed. Written idempotently.
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_server (
  id                TEXT PRIMARY KEY CHECK (id LIKE 'ims\_%' ESCAPE '\'),
  tenant_id         TEXT NOT NULL REFERENCES photos_tenant (id),
  name              TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  slug              TEXT NOT NULL CHECK (slug GLOB '[a-z0-9]*' AND length(slug) BETWEEN 3 AND 40 AND slug NOT GLOB '*[^a-z0-9-]*'),
  hostname          TEXT NOT NULL,
  custom_hostname   TEXT,
  state             TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'deleted')),
  app_major_pinned  TEXT NOT NULL,
  oauth_enabled     INTEGER NOT NULL DEFAULT 0 CHECK (oauth_enabled IN (0, 1)),
  created_by        TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
-- Slugs and hostnames are global: one name on the wire per server.
CREATE UNIQUE INDEX IF NOT EXISTS immich_server_slug ON immich_server (slug) WHERE state <> 'deleted';
CREATE UNIQUE INDEX IF NOT EXISTS immich_server_hostname ON immich_server (hostname) WHERE state <> 'deleted';
CREATE INDEX IF NOT EXISTS immich_server_tenant ON immich_server (tenant_id, state);

CREATE TABLE IF NOT EXISTS immich_server_library (
  tenant_id   TEXT NOT NULL,
  server_id   TEXT NOT NULL REFERENCES immich_server (id),
  library_id  TEXT NOT NULL REFERENCES photos_library (id),
  as_default  INTEGER NOT NULL DEFAULT 0 CHECK (as_default IN (0, 1)),
  PRIMARY KEY (server_id, library_id)
);

CREATE TABLE IF NOT EXISTS immich_server_member (
  tenant_id  TEXT NOT NULL,
  server_id  TEXT NOT NULL REFERENCES immich_server (id),
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  PRIMARY KEY (server_id, user_id)
);

CREATE TABLE IF NOT EXISTS immich_session (
  id            TEXT PRIMARY KEY CHECK (id LIKE 'iss\_%' ESCAPE '\'),
  tenant_id     TEXT NOT NULL,
  server_id     TEXT NOT NULL REFERENCES immich_server (id),
  user_id       TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  device_id     TEXT,
  device_type   TEXT,
  last_seen_at  INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS immich_session_server ON immich_session (tenant_id, server_id, user_id);

CREATE TABLE IF NOT EXISTS immich_api_key (
  id           TEXT PRIMARY KEY CHECK (id LIKE 'iak\_%' ESCAPE '\'),
  tenant_id    TEXT NOT NULL,
  server_id    TEXT NOT NULL REFERENCES immich_server (id),
  user_id      TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  permissions  TEXT NOT NULL DEFAULT '["all"]' CHECK (json_valid(permissions)),
  created_at   INTEGER NOT NULL
);
