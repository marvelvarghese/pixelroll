-- Sharing inside a workspace (photos-api design §1; PXA-6, PXA-8): who an
-- album is shared with, what is said about it, and partners, who see each
-- other's photos. Shared links are in the control shard: a visitor's request
-- has only the link's key, not the tenant.
-- Owner: photos bounded context

-- A person's role in someone else's album; its owner is photos_album.owner_id.
CREATE TABLE IF NOT EXISTS photos_album_member (
  tenant_id  TEXT NOT NULL,
  album_id   TEXT NOT NULL REFERENCES photos_album (id),
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (album_id, user_id)
);
CREATE INDEX IF NOT EXISTS photos_album_member_user ON photos_album_member (tenant_id, user_id);

-- What an album's owner chose, where it is not the default (a row of its own:
-- an ALTER is not safe to run again).
CREATE TABLE IF NOT EXISTS photos_album_setting (
  album_id   TEXT PRIMARY KEY REFERENCES photos_album (id),
  tenant_id  TEXT NOT NULL,
  activity   INTEGER NOT NULL DEFAULT 1 CHECK (activity IN (0, 1)),
  sort       TEXT NOT NULL DEFAULT 'desc' CHECK (sort IN ('asc', 'desc'))
);

-- A like or a comment on an album, or on one photo in it.
CREATE TABLE IF NOT EXISTS photos_activity (
  id          TEXT PRIMARY KEY CHECK (id LIKE 'act\_%' ESCAPE '\'),
  tenant_id   TEXT NOT NULL,
  album_id    TEXT NOT NULL REFERENCES photos_album (id),
  asset_id    TEXT REFERENCES photos_asset (id),
  user_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('like', 'comment')),
  body        TEXT CHECK (body IS NULL OR length(body) BETWEEN 1 AND 2000),
  created_at  INTEGER NOT NULL,
  CHECK ((kind = 'comment') = (body IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS photos_activity_album ON photos_activity (tenant_id, album_id, id);
CREATE INDEX IF NOT EXISTS photos_activity_asset ON photos_activity (tenant_id, asset_id) WHERE asset_id IS NOT NULL;
-- One like a person, for an album or a photo in it.
CREATE UNIQUE INDEX IF NOT EXISTS photos_activity_like ON photos_activity (album_id, coalesce(asset_id, ''), user_id) WHERE kind = 'like';

-- sharer_id lets shared_with_id see their photos; in_timeline is the second
-- person's choice to have them among their own.
CREATE TABLE IF NOT EXISTS photos_partner (
  tenant_id       TEXT NOT NULL,
  sharer_id       TEXT NOT NULL,
  shared_with_id  TEXT NOT NULL,
  in_timeline     INTEGER NOT NULL DEFAULT 0 CHECK (in_timeline IN (0, 1)),
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, sharer_id, shared_with_id),
  CHECK (sharer_id <> shared_with_id)
);
CREATE INDEX IF NOT EXISTS photos_partner_with ON photos_partner (tenant_id, shared_with_id);

-- A person's photos, whichever library they are in: a partner's timeline.
CREATE INDEX IF NOT EXISTS photos_asset_owner ON photos_asset (tenant_id, owner_id, visibility, trashed_at, taken_at DESC, id);
