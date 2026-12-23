-- Rebalancing (placement design §1; PXP-9): moving copies from connections that
-- are too full, or to where a pool's strategy would put them now. One row for
-- each time, which is also where it goes on after a stop.
--   pool_id        only copies that a rule puts in this pool; null: all
--   connection_id  relieving this one connection; null: spreading
--   after_id       the last photo or copy that was looked at
--   freed          bytes this has taken off connection_id, which its provider
--                  may not have noticed yet
-- storage_drain: when emptying a connection began and ended (PXP-8).
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_rebalance (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'rbl\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  pool_id        TEXT,
  connection_id  TEXT,
  reason         TEXT NOT NULL CHECK (reason IN ('asked', 'high_water')),
  state          TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done', 'canceled')),
  after_id       TEXT NOT NULL DEFAULT '',
  planned        INTEGER NOT NULL DEFAULT 0,
  moved          INTEGER NOT NULL DEFAULT 0,
  bytes          INTEGER NOT NULL DEFAULT 0,
  freed          INTEGER NOT NULL DEFAULT 0,
  asked_by       TEXT,
  started_at     INTEGER NOT NULL,
  finished_at    INTEGER
);
CREATE INDEX IF NOT EXISTS storage_rebalance_recent ON storage_rebalance (tenant_id, started_at DESC);

CREATE TABLE IF NOT EXISTS storage_drain (
  connection_id  TEXT PRIMARY KEY REFERENCES storage_connection (id),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  copies         INTEGER NOT NULL,
  started_at     INTEGER NOT NULL,
  finished_at    INTEGER
);
CREATE INDEX IF NOT EXISTS storage_drain_tenant ON storage_drain (tenant_id);
