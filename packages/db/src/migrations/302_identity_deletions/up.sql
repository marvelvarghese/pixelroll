-- 302_identity_deletions: accounts that are being deleted.
--
-- Context: identity
-- Task: PXN-2 (specs/epics/pixelroll-mobile-app/sign-in-and-accounts.md)
--
-- An account closes in one statement list, which also writes these rows; what
-- was in it is then taken away piece by piece by several Workers, and any of
-- that may be cut off and taken up again. Each Worker reads here what it may
-- take away, and never takes a caller's word for it.

CREATE TABLE IF NOT EXISTS identity_deletions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL UNIQUE,
  -- What becomes of the photo files on the storage: left there unless the person asked for them to go.
  files        TEXT NOT NULL DEFAULT 'keep',
  state        TEXT NOT NULL DEFAULT 'running',
  asked_at     TEXT NOT NULL,
  -- Nothing is taken away before this.
  run_after    TEXT NOT NULL,
  next_at      TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  -- The step that did not work, never what a provider said.
  problem      TEXT,
  finished_at  TEXT,

  CONSTRAINT deletions_files_check CHECK (files IN ('keep', 'delete')),
  CONSTRAINT deletions_state_check CHECK (state IN ('running', 'stuck', 'done'))
);

CREATE INDEX IF NOT EXISTS deletions_due_idx ON identity_deletions (next_at) WHERE state <> 'done';

-- The workspaces a deletion is about: those that end with it, and those that go on without the person.
CREATE TABLE IF NOT EXISTS identity_deletion_workspaces (
  deletion_id  TEXT NOT NULL REFERENCES identity_deletions(id),
  org_id       TEXT NOT NULL,
  ends         INTEGER NOT NULL,
  -- When a file last went, or was first asked for: a week after that nothing more is waited for.
  files_at     TEXT,
  -- When photos-worker first found nothing left; it looks once more after that.
  empty_at     TEXT,
  -- Files that were to go and that their storage did not delete.
  files_left   INTEGER NOT NULL DEFAULT 0,
  done_at      TEXT,

  PRIMARY KEY (deletion_id, org_id),
  CONSTRAINT deletion_workspaces_ends_check CHECK (ends IN (0, 1))
);

CREATE INDEX IF NOT EXISTS deletion_workspaces_org_idx ON identity_deletion_workspaces (org_id);

-- An event is deleted only when no entry points at it, which D1 looks up by this column alone.
CREATE INDEX IF NOT EXISTS audit_entries_event_id_idx ON events_audit_entries (event_id);
