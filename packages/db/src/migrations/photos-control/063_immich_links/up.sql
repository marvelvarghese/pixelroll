-- What a virtual Immich server keeps of a shared link made through it (immich-
-- server design §2; PXK-5). PixelRoll keeps only the hash of a link's key; the
-- Immich app lists links with theirs, so that they can be sent again.
--   sealed_key  the key, encrypted with IMMICH_LINKS_KEY (AES-256-GCM)
--   slug        words to have in the address instead of the key
-- Owner: immich-gateway-worker

CREATE TABLE IF NOT EXISTS immich_shared_link (
  link_id     TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  server_id   TEXT NOT NULL REFERENCES immich_server (id),
  sealed_key  TEXT,
  slug        TEXT,
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS immich_shared_link_slug ON immich_shared_link (server_id, slug) WHERE slug IS NOT NULL;
