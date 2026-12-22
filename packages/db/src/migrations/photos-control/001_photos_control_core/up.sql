-- Photos control shard (design §1.1, §1.3): one D1 database per environment,
-- bound as DB_CONTROL. Tenants, libraries, storage connections, pools,
-- policies and transfers. Every row carries tenant_id; queries are scoped by
-- it in the repository layer (PX-10), because D1 has no row-level security.
-- Ids are <prefix>_<ULID>; timestamps are epoch milliseconds.
-- Owner: photos and storage bounded contexts

-- A photos tenant is one project in a workspace (org), assigned to one index
-- shard at creation and never moved.
CREATE TABLE IF NOT EXISTS photos_tenant (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'ten\_%' ESCAPE '\'),
  org_id      TEXT NOT NULL,
  project_id  TEXT NOT NULL,
  shard_id    INTEGER NOT NULL CHECK (shard_id BETWEEN 0 AND 99),
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS photos_tenant_project ON photos_tenant (org_id, project_id);

CREATE TABLE IF NOT EXISTS photos_library (
  id                  TEXT PRIMARY KEY CHECK (id LIKE 'lib\_%' ESCAPE '\'),
  tenant_id           TEXT NOT NULL REFERENCES photos_tenant (id),
  name                TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  policy_id           TEXT,
  home_connection_id  TEXT,
  ai_optin            TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(ai_optin)),
  created_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_library_tenant ON photos_library (tenant_id);

CREATE TABLE IF NOT EXISTS photos_library_member (
  tenant_id   TEXT NOT NULL REFERENCES photos_tenant (id),
  library_id  TEXT NOT NULL REFERENCES photos_library (id),
  user_id     TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  PRIMARY KEY (library_id, user_id)
);
CREATE INDEX IF NOT EXISTS photos_library_member_user ON photos_library_member (tenant_id, user_id);

-- A storage connection: the user's bucket, drive or agent. Credentials live in
-- integrations custody (integration_ref), never here.
CREATE TABLE IF NOT EXISTS storage_connection (
  id               TEXT PRIMARY KEY CHECK (id LIKE 'con\_%' ESCAPE '\'),
  tenant_id        TEXT NOT NULL REFERENCES photos_tenant (id),
  provider         TEXT NOT NULL,
  integration_ref  TEXT NOT NULL,
  label            TEXT NOT NULL,
  root_path        TEXT NOT NULL DEFAULT '',
  mode             TEXT NOT NULL DEFAULT 'rw' CHECK (mode IN ('rw', 'ro', 'append', 'import')),
  role             TEXT NOT NULL DEFAULT 'primary' CHECK (role IN ('primary', 'backup', 'spare')),
  cap_bytes        INTEGER CHECK (cap_bytes IS NULL OR cap_bytes > 0),
  priority         INTEGER NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 9),
  failure_domain   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(failure_domain)),
  tier             TEXT NOT NULL DEFAULT 'hot' CHECK (tier IN ('hot', 'warm', 'cold')),
  health_score     REAL NOT NULL DEFAULT 1.0 CHECK (health_score BETWEEN 0 AND 1),
  breaker          TEXT NOT NULL DEFAULT 'closed' CHECK (breaker IN ('closed', 'open', 'half_open')),
  quota_used       INTEGER,
  quota_total      INTEGER,
  quota_read_at    INTEGER,
  state            TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'draining', 'removed')),
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_connection_tenant ON storage_connection (tenant_id, state);

CREATE TABLE IF NOT EXISTS storage_pool (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'pol\_%' ESCAPE '\'),
  tenant_id   TEXT NOT NULL REFERENCES photos_tenant (id),
  name        TEXT NOT NULL,
  strategy    TEXT NOT NULL DEFAULT 'rendezvous'
              CHECK (strategy IN ('rendezvous', 'priority_fill', 'balance', 'two_choices', 'latency')),
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_pool_tenant ON storage_pool (tenant_id);

CREATE TABLE IF NOT EXISTS storage_pool_member (
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  pool_id        TEXT NOT NULL REFERENCES storage_pool (id),
  connection_id  TEXT NOT NULL REFERENCES storage_connection (id),
  PRIMARY KEY (pool_id, connection_id)
);

-- Placement policy rules as the canonical JSON (design §1.4). A new version is
-- a new row; libraries point at the version they use.
CREATE TABLE IF NOT EXISTS storage_policy (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'plc\_%' ESCAPE '\'),
  tenant_id   TEXT NOT NULL REFERENCES photos_tenant (id),
  name        TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  rules       TEXT NOT NULL CHECK (json_valid(rules)),
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_policy_tenant ON storage_policy (tenant_id, name, version);

CREATE TABLE IF NOT EXISTS storage_transfer (
  id                  TEXT PRIMARY KEY CHECK (id LIKE 'trf\_%' ESCAPE '\'),
  tenant_id           TEXT NOT NULL REFERENCES photos_tenant (id),
  kind                TEXT NOT NULL
                      CHECK (kind IN ('upload', 'copy', 'move', 'repair', 'rebalance', 'drain', 'scrub')),
  priority            INTEGER NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 9),
  asset_id            TEXT,
  from_connection_id  TEXT,
  to_connection_id    TEXT,
  state               TEXT NOT NULL DEFAULT 'queued'
                      CHECK (state IN ('queued', 'running', 'done', 'failed', 'canceled')),
  attempts            INTEGER NOT NULL DEFAULT 0,
  error               TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_transfer_queue ON storage_transfer (tenant_id, state, priority, created_at);
CREATE INDEX IF NOT EXISTS storage_transfer_asset ON storage_transfer (tenant_id, asset_id);
