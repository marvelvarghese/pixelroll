-- A transfer that makes one of a photo's shards, or a whole copy from its shards
-- (placement design §1; PXP-12), beside storage_transfer_copy. It has no single
-- source: it reads whatever copies and shards there are when it runs.
--   shard_index  which shard it makes; null: the whole file, from shards
--   k, m         how the photo is cut, if it is not yet
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_transfer_shard (
  transfer_id  TEXT PRIMARY KEY REFERENCES storage_transfer (id),
  tenant_id    TEXT NOT NULL REFERENCES photos_tenant (id),
  shard_index  INTEGER,
  k            INTEGER NOT NULL,
  m            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_transfer_shard_tenant ON storage_transfer_shard (tenant_id);
