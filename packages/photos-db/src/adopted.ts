import type { IndexScope } from "./scope.js";

// Files on a connection that are photos here and belong to the person (import
// design §1; PXM-1). They were there before PixelRoll and stay when it goes:
// whatever is about to delete, move, overwrite or lock a file asks here first.
// Rows are never deleted, so work that began earlier finds them too.

export async function isAdopted(s: IndexScope, connectionId: string, path: string): Promise<boolean> {
  return (await s.count("photos_adopted_file", { connection_id: connectionId, path })) > 0;
}

interface Copy {
  connection_id: string;
  path: string;
}
const keyOf = (c: Copy) => `${c.connection_id} ${c.path}`;

/** Of these photos' files, the ones that belong to the person. */
export async function adoptedAmong(s: IndexScope, assetIds: string[]): Promise<(c: Copy) => boolean> {
  if (assetIds.length === 0) return () => false;
  const rows = await s.select<Copy>("photos_adopted_file", { asset_id: { in: assetIds } }, { columns: ["connection_id", "path"] });
  const theirs = new Set(rows.map(keyOf));
  return (c) => theirs.has(keyOf(c));
}

/** How many files stay where they are when these photos are deleted for good. */
export async function filesLeft(s: IndexScope, assetIds: string[]): Promise<number> {
  const theirs = await adoptedAmong(s, assetIds);
  return (assetIds.length ? await s.select<Copy>("photos_replica", { asset_id: { in: assetIds } }, { columns: ["connection_id", "path"] }) : []).filter(theirs).length;
}

/** The row that says so. Goes in the batch that makes the file a copy of a photo, or moves it. */
export function adoptStatement(s: IndexScope, f: { connectionId: string; path: string; assetId: string; importId: string }, now: number): D1PreparedStatement {
  return s.upsertStatement("photos_adopted_file", ["tenant_id", "connection_id", "path"], { connection_id: f.connectionId, path: f.path, asset_id: f.assetId, import_id: f.importId, adopted_at: now });
}
