-- Who may sign in to a virtual Immich server (immich-server design §1;
-- PXK-1): everyone in the workspace, or only the people in
-- immich_server_member. A table of its own, because an ALTER is not safe to
-- run again. A server without a row is from before there was a choice, when
-- everyone could.
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_server_access (
  server_id   TEXT PRIMARY KEY REFERENCES immich_server (id),
  tenant_id   TEXT NOT NULL,
  everyone    INTEGER NOT NULL DEFAULT 1 CHECK (everyone IN (0, 1)),
  updated_at  INTEGER NOT NULL
);
