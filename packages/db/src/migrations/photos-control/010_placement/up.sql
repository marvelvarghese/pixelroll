-- Placement (placement design §1; PXP-3, PXP-15). Tables of their own beside
-- the ones they add to: a new table can be created idempotently where a series
-- of ALTERs could not be resumed.
--
-- storage_setting: what holds for a whole tenant.
--   default_policy_id   the policy of libraries that name none; null: by role
-- storage_transfer_copy: a transfer that makes one of a photo's own copies.
--   derivative_id       the made file (a thumbnail), when it is one
--   replaces            the replica row of the bad copy it takes the place of
--   checksum_sha1       the photo's file when this was asked for: a copy of an
--                       older file must not be written down as one of a newer
-- Owner: storage bounded context

CREATE TABLE IF NOT EXISTS storage_setting (
  tenant_id          TEXT PRIMARY KEY REFERENCES photos_tenant (id),
  default_policy_id  TEXT,
  updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS storage_transfer_copy (
  transfer_id    TEXT PRIMARY KEY REFERENCES storage_transfer (id),
  tenant_id      TEXT NOT NULL REFERENCES photos_tenant (id),
  asset_id       TEXT NOT NULL,
  derivative_id  TEXT,
  replaces       TEXT,
  checksum_sha1  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS storage_transfer_copy_tenant ON storage_transfer_copy (tenant_id);
CREATE INDEX IF NOT EXISTS photos_library_policy ON photos_library (tenant_id, policy_id) WHERE policy_id IS NOT NULL;
