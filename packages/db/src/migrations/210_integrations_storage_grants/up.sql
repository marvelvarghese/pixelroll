-- Storage credential custody for every provider (storage-hub design §4, PXH-4).
-- integrations_storage_credentials names its two providers in a CHECK, which
-- SQLite cannot change in place, so this table takes over from it: the code
-- validates providers instead. It also keeps the current access token,
-- encrypted like the grant, so a provider is not asked for a new one per call,
-- and it can take a refresh token that changes with every use (OneDrive, Box):
-- `version` and `refresh_lock_until` let one caller refresh at a time.
-- Existing credentials are copied; the old table stays, unread.
-- Written idempotently.
-- Owner: integrations bounded context

CREATE TABLE IF NOT EXISTS integrations_storage_grants (
  id                  TEXT PRIMARY KEY CHECK (id LIKE 'isc\_%' ESCAPE '\'),
  org_id              TEXT NOT NULL,
  provider            TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('s3_keys', 'oauth_refresh', 'oauth_token', 'basic', 'account_key')),
  envelope            TEXT NOT NULL CHECK (json_valid(envelope)),
  facts               TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(facts)),
  access_envelope     TEXT CHECK (access_envelope IS NULL OR json_valid(access_envelope)),
  access_expires_at   INTEGER,
  refresh_lock_until  INTEGER NOT NULL DEFAULT 0,
  version             INTEGER NOT NULL DEFAULT 1,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_by          TEXT NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS integrations_storage_grants_org ON integrations_storage_grants (org_id, status);

INSERT OR IGNORE INTO integrations_storage_grants (id, org_id, provider, kind, envelope, facts, status, created_by, created_at, updated_at)
SELECT id, org_id, provider, kind, envelope, facts, status, created_by, created_at, updated_at FROM integrations_storage_credentials;

-- Connect states carry what was asked for (the access level) and the PKCE
-- verifier, which is only useful with the client secret and the code.
CREATE TABLE IF NOT EXISTS integrations_storage_connects (
  state_hash     TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  provider       TEXT NOT NULL,
  access         TEXT NOT NULL,
  code_verifier  TEXT NOT NULL,
  created_by     TEXT NOT NULL,
  return_to      TEXT NOT NULL,
  expires_at     INTEGER NOT NULL
);
