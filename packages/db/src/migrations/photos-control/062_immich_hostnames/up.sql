-- A hostname of its owner's for a virtual Immich server (immich-server design
-- §2; PXK-3), through Cloudflare for SaaS. One for a server, and a hostname is
-- one server's, whichever workspace it is in.
--   provider_id  Cloudflare's id for it; null until Cloudflare has taken it
--   state        served only when active: its owner has proven it is theirs
--   record       the DNS record that proves it, as JSON; null when there is none
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_hostname (
  server_id    TEXT PRIMARY KEY REFERENCES immich_server (id),
  tenant_id    TEXT NOT NULL,
  hostname     TEXT NOT NULL UNIQUE,
  provider_id  TEXT,
  state        TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active')),
  record       TEXT CHECK (record IS NULL OR json_valid(record)),
  problem      TEXT,
  created_at   INTEGER NOT NULL,
  checked_at   INTEGER NOT NULL
);
