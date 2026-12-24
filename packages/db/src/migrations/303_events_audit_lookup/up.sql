-- 303_events_audit_lookup: the entries of an event, found by the event alone.
--
-- Context: events
-- Task: PXN-2
--
-- An event is deleted only when no entry points at it. D1 looks that up by this
-- column for each event, and without the index it reads all entries each time.

CREATE INDEX IF NOT EXISTS audit_entries_event_id_idx ON events_audit_entries (event_id);
