-- Home agents (home-agent design §1, PXG-2): programs people run at home, and
-- the one-time codes they are paired with. Codes and tokens are kept as SHA-256
-- only. `abilities` is what the agent last said about itself (contracts,
-- AgentAbilities); `last_seen_at` is kept to the hour while it is connected.
-- Written idempotently.
-- Owner: photos bounded context (storage-hub-worker)

CREATE TABLE IF NOT EXISTS home_agent (
  id            TEXT PRIMARY KEY CHECK (id LIKE 'agt\_%' ESCAPE '\'),
  tenant_id     TEXT NOT NULL REFERENCES photos_tenant (id),
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL CHECK (length(token_hash) = 64),
  state         TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'revoked')),
  version       TEXT,
  system        TEXT,
  abilities     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(abilities)),
  last_seen_at  INTEGER,
  created_by    TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS home_agent_tenant ON home_agent (tenant_id, state);

CREATE TABLE IF NOT EXISTS home_agent_code (
  code_hash     TEXT PRIMARY KEY CHECK (length(code_hash) = 64),
  tenant_id     TEXT NOT NULL REFERENCES photos_tenant (id),
  name          TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  expires_at    INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS home_agent_code_tenant ON home_agent_code (tenant_id, expires_at);
