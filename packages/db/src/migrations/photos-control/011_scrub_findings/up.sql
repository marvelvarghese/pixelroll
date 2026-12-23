-- What a scrub looked at and what it found (placement design §1; PXP-6,
-- PXP-7), beside storage_scrub_run, whose rules cannot be changed in place.
--
-- storage_scrub_scope: a run that was not the weekly or the daily one.
--   connection_id  only this connection's copies; null: all
--   reason         why: 'asked' by a person, or 'reconnected'
-- storage_scrub_finding: each copy a run found missing or damaged, once
-- however often a part of the run is done again; repaired_at when the photo
-- had that copy again.
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_scrub_scope (
  run_id         TEXT PRIMARY KEY REFERENCES storage_scrub_run (id),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  connection_id  TEXT,
  reason         TEXT NOT NULL,
  asked_by       TEXT
);

CREATE TABLE IF NOT EXISTS storage_scrub_finding (
  run_id         TEXT NOT NULL REFERENCES storage_scrub_run (id),
  replica_id     TEXT NOT NULL,
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  connection_id  TEXT NOT NULL,
  asset_id       TEXT,
  state          TEXT NOT NULL CHECK (state IN ('missing', 'damaged')),
  found_at       INTEGER NOT NULL,
  repaired_at    INTEGER,
  PRIMARY KEY (run_id, replica_id)
);
CREATE INDEX IF NOT EXISTS storage_scrub_finding_replica ON storage_scrub_finding (tenant_id, replica_id) WHERE repaired_at IS NULL;
CREATE INDEX IF NOT EXISTS storage_scrub_finding_run ON storage_scrub_finding (tenant_id, run_id, connection_id);
