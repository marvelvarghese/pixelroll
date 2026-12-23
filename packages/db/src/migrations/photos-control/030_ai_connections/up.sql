-- AI connections (ai-integrations design §1, PXI-1): a model a workspace
-- connected. Its key lives in integrations custody (integration_ref), never
-- here. `tasks` is what the last probe found, by task; `models` is the model
-- used for each. `endpoint` never changes after creation, so a key is only ever
-- sent to the host it was entered for. A library's routes and opt-in are in
-- photos_library.ai_optin.
-- Written idempotently.
-- Owner: photos bounded context

CREATE TABLE IF NOT EXISTS photos_ai_connection (
  id               TEXT PRIMARY KEY CHECK (id LIKE 'aic\_%' ESCAPE '\'),
  tenant_id        TEXT NOT NULL REFERENCES photos_tenant (id),
  provider         TEXT NOT NULL,
  integration_ref  TEXT NOT NULL,
  label            TEXT NOT NULL,
  endpoint         TEXT NOT NULL,
  models           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(models)),
  tasks            TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(tasks)),
  call_cap         INTEGER CHECK (call_cap IS NULL OR call_cap >= 0),
  state            TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused', 'removed')),
  created_by       TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_ai_connection_tenant ON photos_ai_connection (tenant_id, state);
