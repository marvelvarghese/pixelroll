-- Photos kept as shards (placement design §1; PXP-12). A shard is no copy, so it
-- is not in photos_replica: nothing that counts copies can take one for a photo.
--
-- photos_erasure: how a photo's file was cut. Written once it was certain that
--   what is being cut is the file.
--     sha256, checksum_sha1   of the whole file
--     sums                    JSON: the SHA-256 of each shard, by index. A shard
--                             that is made again has to come to the same.
-- photos_shard: one shard on one connection, as a copy is in photos_replica.
--     state   ok | suspect | missing | draining, as there
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS photos_erasure (
  asset_id       TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL,
  k              INTEGER NOT NULL CHECK (k BETWEEN 2 AND 30),
  m              INTEGER NOT NULL CHECK (m BETWEEN 1 AND 30),
  size_bytes     INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  checksum_sha1  TEXT NOT NULL,
  sums           TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_erasure_tenant ON photos_erasure (tenant_id);

CREATE TABLE IF NOT EXISTS photos_shard (
  id                 TEXT PRIMARY KEY CHECK (id LIKE 'shd\_%' ESCAPE '\'),
  tenant_id          TEXT NOT NULL,
  asset_id           TEXT NOT NULL,
  shard_index        INTEGER NOT NULL,
  connection_id      TEXT NOT NULL,
  path               TEXT NOT NULL,
  provider_checksum  TEXT,
  checksum_kind      TEXT NOT NULL,
  sha256             TEXT NOT NULL,
  size_bytes         INTEGER NOT NULL,
  state              TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'suspect', 'missing', 'draining', 'trashed')),
  verified_at        INTEGER,
  created_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_shard_asset ON photos_shard (tenant_id, asset_id, shard_index);
CREATE INDEX IF NOT EXISTS photos_shard_connection ON photos_shard (tenant_id, connection_id, path);
CREATE INDEX IF NOT EXISTS photos_shard_page ON photos_shard (tenant_id, id);
