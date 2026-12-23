import type { FileIndex } from "@saas/photos-db";
import { AdapterError, type FileEntry, type StorageAdapter } from "@saas/storage-adapters";

// Keeping a connection's file index (storage-hub design §1; PXH-11), as steps
// of one page each, so that a listing of any size can stop and go on. The
// Durable Object in file-indexer.ts stores the state between steps.
//
// A full listing: take the change list's cursor, list everything, drop what the
// listing did not see, then apply what changed meanwhile. After that only the
// changes are read. A provider without a change list is listed again daily.

export type Phase = "idle" | "start" | "list" | "sweep" | "feed";

export interface IndexState {
  phase: Phase;
  /** Marks the rows of the last full listing; its start, in epoch ms. */
  scan: number;
  /** Where the listing goes on. */
  listCursor: string | null;
  /** Where the change list goes on; null for a provider without one. */
  feedCursor: string | null;
  /** The change list has answered since the last full listing. */
  fed: boolean;
  /** Files seen by the listing that is running. */
  seen: number;
  /** Files in the index, once it was complete. */
  files: number | null;
  /** When the last full listing was complete. */
  listedAt: number | null;
  /** When the index was last known to match the provider. */
  currentAt: number | null;
  /** Listings in a row that had to start over. */
  restarts: number;
}

export const newState = (): IndexState => ({ phase: "start", scan: 0, listCursor: null, feedCursor: null, fed: false, seen: 0, files: null, listedAt: null, currentAt: null, restarts: 0 });

const DAY = 24 * 60 * 60 * 1000;
/** With a change list, a full listing now and then corrects what it does not report. */
const LIST_AGAIN = { feed: 7 * DAY, none: DAY };

/** What to do when it is time to look again. */
export function wake(s: IndexState, now: number, full = false): void {
  if (s.phase !== "idle") return;
  const due = s.listedAt === null || now - s.listedAt >= (s.feedCursor === null ? LIST_AGAIN.none : LIST_AGAIN.feed);
  if (full || due) s.phase = "start";
  else if (s.feedCursor !== null) s.phase = "feed";
}

type Store = Pick<FileIndex, "save" | "forget" | "sweep" | "count">;

const toRow = (e: FileEntry) => ({ ref: e.path, name: e.name, sizeBytes: e.sizeBytes, checksum: e.providerChecksum, checksumKind: e.checksumKind, modifiedAt: e.modifiedAt ?? null });
/** Our own check files come and go. */
const rows = (entries: FileEntry[]) => entries.filter((e) => !e.name.startsWith(".pixelroll/")).map(toRow);

const isCode = (err: unknown, ...codes: AdapterError["code"][]): boolean => err instanceof AdapterError && codes.includes(err.code);

/** Does the next page of work. The state is changed only when the page is safely stored. */
export async function step(s: IndexState, adapter: StorageAdapter, store: Store, now: number): Promise<void> {
  switch (s.phase) {
    case "idle":
      return;
    case "start": {
      let cursor: string | null = null;
      if (adapter.changes) {
        try {
          cursor = (await adapter.changes(null)).cursor;
        } catch (err) {
          // Some accounts have no change list where others of the provider do.
          if (!isCode(err, "invalid", "not_found", "scope")) throw err;
        }
      }
      Object.assign(s, { phase: "list", scan: Math.max(now, s.scan + 1), listCursor: null, feedCursor: cursor, fed: false, seen: 0 } satisfies Partial<IndexState>);
      return;
    }
    case "list": {
      let page;
      try {
        page = await adapter.list({ cursor: s.listCursor });
      } catch (err) {
        // The provider forgot the page we were on: from the top, a few times.
        if (s.listCursor === null || s.restarts >= 3 || !isCode(err, "invalid", "cursor_expired")) throw err;
        s.restarts++;
        s.phase = "start";
        return;
      }
      const found = rows(page.entries);
      await store.save(found, s.scan);
      s.seen += found.length;
      s.listCursor = page.cursor;
      if (page.cursor === null) s.phase = "sweep";
      return;
    }
    case "sweep": {
      if (!(await store.sweep(s.scan))) return;
      Object.assign(s, { files: await store.count(), listedAt: now, currentAt: now, restarts: 0, phase: s.feedCursor === null ? "idle" : "feed" } satisfies Partial<IndexState>);
      return;
    }
    case "feed": {
      let page;
      try {
        page = await adapter.changes!(s.feedCursor);
      } catch (err) {
        if (!isCode(err, "cursor_expired", "invalid", "not_found")) throw err;
        // Refusing one it has only just given out, it has no change list to speak
        // of: listing again would end here again, so it is listed daily instead.
        if (s.fed) s.phase = "start";
        else Object.assign(s, { phase: "idle", feedCursor: null } satisfies Partial<IndexState>);
        return;
      }
      s.fed = true;
      // In this order: a folder that was removed and made again is in both.
      await store.forget(page.removed);
      await store.save(rows(page.changed), s.scan);
      if (page.removed.length || page.changed.length) s.files = await store.count();
      s.feedCursor = page.cursor;
      if (!page.more) {
        s.phase = "idle";
        s.currentAt = now;
      }
    }
  }
}
