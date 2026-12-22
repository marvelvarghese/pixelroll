-- Scrub runs (placement design §1, PX-15): one row per pass over a tenant's
-- copies, for the health view and the scrub history. Written idempotently.
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_scrub_run (
  id           TEXT PRIMARY KEY CHECK (id LIKE 'scr\_%' ESCAPE '\'),
  tenant_id    TEXT NOT NULL REFERENCES photos_tenant (id),
  kind         TEXT NOT NULL CHECK (kind IN ('full', 'sample')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  checked      INTEGER NOT NULL DEFAULT 0,
  ok           INTEGER NOT NULL DEFAULT 0,
  missing      INTEGER NOT NULL DEFAULT 0,
  mismatch     INTEGER NOT NULL DEFAULT 0,
  errors       INTEGER NOT NULL DEFAULT 0,
  repaired     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS storage_scrub_run_tenant ON storage_scrub_run (tenant_id, started_at DESC);
