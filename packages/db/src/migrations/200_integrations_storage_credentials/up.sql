-- Storage credential custody (photos design §4, PX-12). Provider keys and
-- OAuth refresh tokens for a workspace's storage connections live here, in
-- integrations custody, encrypted with AES-256-GCM (STORAGE_CREDENTIALS_KEY).
-- storage-hub-worker never stores them: it mints short-lived credentials per
-- call over the internal service binding. Written idempotently.
-- Owner: integrations bounded context

CREATE TABLE IF NOT EXISTS integrations_storage_credentials (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'isc\_%' ESCAPE '\'),
  org_id      TEXT NOT NULL,
  provider    TEXT NOT NULL CHECK (provider IN ('s3-compatible', 'google-drive')),
  kind        TEXT NOT NULL CHECK (kind IN ('s3_keys', 'oauth_refresh')),
  envelope    TEXT NOT NULL CHECK (json_valid(envelope)),
  facts       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(facts)),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS integrations_storage_credentials_org ON integrations_storage_credentials (org_id, status);

-- Single-use OAuth connect states (hash only): the browser round-trips the
-- raw state through the provider; the callback burns the row.
CREATE TABLE IF NOT EXISTS integrations_storage_oauth_states (
  state_hash  TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  provider    TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  return_to   TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
);
