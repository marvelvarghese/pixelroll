-- 300_identity_devices: phones that stay signed in, and the app's one-time codes.
--
-- Context: identity
-- Task: PXN-3 (specs/epics/pixelroll-mobile-app/sign-in-and-accounts.md)
--
-- A phone holds a renewal token and gets sessions of an hour with it. Only
-- hashes are kept. `renewal_hash` is the token the phone is known to have,
-- `next_hash` the one it was sent last and has not used yet: until it does, both
-- are good, because the answer that carried the new one may have been lost.
-- `family_hash` is the part that all tokens of one phone share. A token with the
-- right family and a wrong rest was this phone's once, so somebody copied it.
--
-- Sessions from before have no device and go on until they expire.

CREATE TABLE IF NOT EXISTS identity_devices (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES identity_users(id),
  -- What was used to sign in, where it is something that can be taken away.
  identity_id    TEXT,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL,
  family_hash    TEXT NOT NULL,
  renewal_hash   TEXT NOT NULL,
  next_hash      TEXT,
  created_at     TEXT NOT NULL,
  last_used_at   TEXT NOT NULL,
  revoked_at     TEXT,
  revoked_reason TEXT,

  CONSTRAINT devices_kind_check CHECK (kind IN ('android', 'ios', 'other')),
  CONSTRAINT devices_reason_check CHECK (revoked_reason IS NULL OR revoked_reason IN ('signed_out', 'ended', 'copied'))
);

CREATE INDEX IF NOT EXISTS devices_user_id_idx ON identity_devices (user_id);

ALTER TABLE identity_sessions ADD COLUMN device_id TEXT;

CREATE INDEX IF NOT EXISTS sessions_device_id_idx ON identity_sessions (device_id) WHERE device_id IS NOT NULL;

-- After Google or GitHub an app is sent a code, never a session. It works once,
-- for a minute, and only with the secret whose SHA-256 is `challenge` (PKCE).
CREATE TABLE IF NOT EXISTS identity_app_codes (
  code_hash    TEXT PRIMARY KEY,
  client       TEXT NOT NULL,
  challenge    TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES identity_users(id),
  identity_id  TEXT,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  consumed_at  TEXT,
  device_id    TEXT
);

CREATE INDEX IF NOT EXISTS app_codes_user_id_idx ON identity_app_codes (user_id);
