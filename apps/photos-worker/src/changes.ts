import { newId, type IndexScope } from "@saas/photos-db";

// Writing to the change feed (photos-api design §1, §4): every change appends
// to `photos_change` in the batch that makes it.
//
// The table's `entity` column takes a fixed list of words, from before albums
// had members and photos had tags, and SQLite cannot change such a list in
// place. Other things are written as entity `user` with the real kind in front
// of the id (`partner/usr_…/usr_…`); `readChange` undoes it, so nothing
// outside this file knows.

/** What a change can be about. */
export type ChangeKind = "asset" | "album" | "album_asset" | "library" | "activity" | "partner" | "shared_link" | "tag" | "stack" | "memory" | "access";
const OWN_WORD = new Set<string>(["asset", "album", "album_asset", "library", "replica", "derivative"]);

const row = (kind: ChangeKind, id: string, op: "upsert" | "delete", now: number, libraryId: string | null) => {
  const own = OWN_WORD.has(kind);
  return { id: newId("chg", now), library_id: libraryId, entity: own ? kind : "user", entity_id: own ? id : `${kind}/${id}`, op, at: now };
};

export function change(s: IndexScope, kind: ChangeKind, id: string, op: "upsert" | "delete", now: number, libraryId: string | null = null): D1PreparedStatement {
  return s.insertStatement("photos_change", row(kind, id, op, now, libraryId));
}

/** The same change to many things, in one statement. */
export function changes(s: IndexScope, kind: ChangeKind, ids: string[], op: "upsert" | "delete", now: number, libraryId: string | null = null): D1PreparedStatement {
  return s.insertManyStatement("photos_change", ids.map((id) => row(kind, id, op, now, libraryId)));
}

export function readChange(entity: string, entityId: string): { kind: string; id: string } {
  const cut = entity === "user" ? entityId.indexOf("/") : -1;
  return cut > 0 ? { kind: entityId.slice(0, cut), id: entityId.slice(cut + 1) } : { kind: entity, id: entityId };
}

/**
 * A person has been let into an album or a library, or put out of it. Written
 * for them, because the thing itself is no longer theirs to hear about.
 */
export const access = (s: IndexScope, userId: string, what: "album" | "library", id: string, op: "upsert" | "delete", now: number): D1PreparedStatement => change(s, "access", `${userId}/${what}/${id}`, op, now);

/** A photo in an album, as one id. */
export const albumAssetId = (albumId: string, assetId: string): string => `${albumId}/${assetId}`;
