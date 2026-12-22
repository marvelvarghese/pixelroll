-- Connection probes (storage-hub design §1, PXH-3): what each check of a
-- storage connection found, for its health history. `error` is our wording
-- with the adapter's error code, never a provider message or a credential.
-- Written idempotently.
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_connection_probe (
  id             TEXT PRIMARY KEY CHECK (id LIKE 'prb\_%' ESCAPE '\'),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  connection_id  TEXT NOT NULL REFERENCES storage_connection (id),
  kind           TEXT NOT NULL CHECK (kind IN ('auth', 'quota', 'latency', 'write')),
  ok             INTEGER NOT NULL CHECK (ok IN (0, 1)),
  latency_ms     INTEGER NOT NULL CHECK (latency_ms >= 0),
  error          TEXT,
  at             INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_connection_probe_history ON storage_connection_probe (tenant_id, connection_id, at DESC);
