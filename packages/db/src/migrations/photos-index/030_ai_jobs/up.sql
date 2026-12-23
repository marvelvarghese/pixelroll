-- AI jobs (ai-integrations design §4, PXI-3): one row per photo and task, which
-- is both the queue and the record of what was done, by which model. Only a
-- library that opted in gets rows. `priority` puts new photos before a backfill.
-- No foreign key: deleting a photo must not wait for this table.
-- Written idempotently.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_ai_job (
  tenant_id   TEXT NOT NULL,
  library_id  TEXT NOT NULL,
  asset_id    TEXT NOT NULL,
  task        TEXT NOT NULL CHECK (task IN ('caption', 'ocr', 'faces')),
  state       TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed', 'skipped')),
  priority    INTEGER NOT NULL DEFAULT 5 CHECK (priority BETWEEN 1 AND 9),
  attempts    INTEGER NOT NULL DEFAULT 0,
  not_before  INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  model_id    TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, asset_id, task)
);
CREATE INDEX IF NOT EXISTS photos_ai_job_queue ON photos_ai_job (tenant_id, state, priority, not_before);
CREATE INDEX IF NOT EXISTS photos_ai_job_library ON photos_ai_job (tenant_id, library_id, task, state);
