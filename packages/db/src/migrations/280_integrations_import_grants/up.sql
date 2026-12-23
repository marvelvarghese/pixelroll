-- Import credential custody (import design §4, PXM-2): the key of a server a
-- person imports photos from, encrypted like a storage grant and erased when the
-- import is over. A table of its own, so neither a storage nor a model caller
-- can ever mint one.
-- Written idempotently.
-- Owner: integrations bounded context

CREATE TABLE IF NOT EXISTS integrations_import_grants (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'iim\_%' ESCAPE '\'),
  org_id      TEXT NOT NULL,
  provider    TEXT NOT NULL,
  envelope    TEXT NOT NULL CHECK (json_valid(envelope)),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS integrations_import_grants_org ON integrations_import_grants (org_id, status);
