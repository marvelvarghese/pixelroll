// Wire types for bringing photos in from where they already are (import design
// §1, §2), in the baseline `{ data, meta }` envelope.

/** folder: photos on a connection, where they are. The others are added as they are built. */
export type ImportKind = "folder" | "immich" | "takeout" | "picker";

export type ImportState =
  | "running"
  | "done"
  /** It stopped, and `problem` says why. `:resume` goes on where it was. */
  | "failed"
  | "cancelled"
  /** What it added is being put in the trash. */
  | "undoing"
  | "undone";

/** Why an import stopped, or waits. */
export type ImportProblem =
  | "library_forbidden"
  | "not_a_manager"
  | "connection_removed"
  | "connection_paused"
  | "storage_unavailable"
  | "encryption_required"
  | "internal_error";

/** Why one file was not added. */
export type ImportItemReason =
  /** The library has this very file. */
  | "in_library"
  | "in_trash"
  /** The file is a photo in a library that is not this one. */
  | "in_use"
  /** The library would not take it; nothing more can be said. */
  | "not_added"
  | "empty"
  | "source_gone"
  | "source_changed"
  | "scope_insufficient"
  | "storage_unavailable"
  | "internal_error";

/** POST …/photos/libraries/{lib}/imports. The files of a folder stay where they are and become the photos' first copies. */
export interface NewFolderImport {
  kind: "folder";
  connectionId: string;
  /** Its path as the connection's files are listed, such as `Pictures/2019`; empty for all of it. */
  folder: string;
}
export type NewPhotoImport = NewFolderImport;

export interface ImportCounts {
  /** Photos and videos found so far. */
  found: number;
  waiting: number;
  added: number;
  /** Already in the library. */
  duplicate: number;
  skipped: number;
  failed: number;
  /** Put in the trash again by `:undo`. */
  undone: number;
  /** Files that are no photo or video, which are not listed. */
  otherFiles: number;
}

/** GET …/photos/imports/{imp}. Only whoever started an import sees it. */
export interface PhotoImport {
  id: string;
  libraryId: string;
  kind: ImportKind;
  source: { connectionId?: string; folder?: string };
  state: ImportState;
  /** find: looking at what there is; take: adding it. Null when it is not running. */
  phase: "find" | "take" | null;
  counts: ImportCounts;
  /** Set while it waits, too: it goes on by itself when `state` is `running`. */
  problem: ImportProblem | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export type ImportItemState = "pending" | "added" | "duplicate" | "skipped" | "failed" | "undone";
/** GET …/photos/imports/{imp}/items?state=&cursor= */
export interface ImportItem {
  name: string;
  sizeBytes: number;
  state: ImportItemState;
  reason: ImportItemReason | null;
  assetId: string | null;
}
