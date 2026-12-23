-- AI credential custody (ai-integrations design §4, PXI-1): the key of a model
-- a workspace connected, encrypted like a storage grant. A table of its own, so
-- a storage caller can never mint a model key, nor the other way round.
-- Written idempotently.
-- Owner: integrations bounded context

CREATE TABLE IF NOT EXISTS integrations_ai_grants (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'iai\_%' ESCAPE '\'),
  org_id      TEXT NOT NULL,
  provider    TEXT NOT NULL,
  envelope    TEXT NOT NULL CHECK (json_valid(envelope)),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS integrations_ai_grants_org ON integrations_ai_grants (org_id, status);
