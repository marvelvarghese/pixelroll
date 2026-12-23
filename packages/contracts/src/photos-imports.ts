// Wire types for bringing photos in from where they already are (import design
// §1, §2), in the baseline `{ data, meta }` envelope.
import type { StorageManifestField } from "./photos.js";

/** folder: photos on a connection, where they are. The others are copied into the library's storage. */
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
  /** No connection has room, or may be written to. */
  | "storage_full"
  | "no_writable_storage"
  /** The server the photos are on does not answer. */
  | "source_unavailable"
  /** It no longer takes the key, or the key may not do what is needed: `:resume` with another. */
  | "source_refused"
  /** The key was erased when the import ended: `:resume` with it again. */
  | "key_needed"
  /** Nothing was chosen in time, or what was chosen cannot be read any more: start a new import. */
  | "selection_expired"
  | "internal_error";

/** Why one file was not added. */
export type ImportItemReason =
  /** The library has this very file. */
  | "in_library"
  | "in_trash"
  /** Deleted where it comes from. */
  | "trashed_there"
  /** The file is a photo in a library that is not this one. */
  | "in_use"
  /** The library would not take it; nothing more can be said. */
  | "not_added"
  /** Another person's, and the import was not asked for those. */
  | "not_yours"
  | "unsupported_type"
  /** The archive, or the file in it, is not what it says it is. */
  | "damaged"
  /** An archive with nothing of Google Photos in it. */
  | "not_takeout"
  | "empty"
  | "source_gone"
  | "source_changed"
  | "source_unavailable"
  | "scope_insufficient"
  | "storage_unavailable"
  /** The storage takes no file this large. */
  | "too_large"
  | "internal_error";

/** POST …/photos/libraries/{lib}/imports. The files of a folder stay where they are and become the photos' first copies. */
export interface NewFolderImport {
  kind: "folder";
  connectionId: string;
  /** Its path as the connection's files are listed, such as `Pictures/2019`; empty for all of it. */
  folder: string;
}
/**
 * An Immich server's photos, copied into this library with their albums, tags,
 * favourites, archive, dates, places and descriptions. Nothing on it is changed.
 */
export interface NewImmichImport {
  kind: "immich";
  /** Its https address, as typed into a browser. */
  url: string;
  /** Kept encrypted while the import needs it, and never shown again. */
  apiKey: string;
  /** Also albums other people share with the key's owner, with their photos in them. */
  sharedAlbums?: boolean;
}
/**
 * A Google Takeout whose ZIPs are in a folder on a connection: its photos are
 * copied into this library with their dates, places, words and albums. The ZIPs
 * stay as they are.
 */
export interface NewTakeoutImport {
  kind: "takeout";
  connectionId: string;
  folder: string;
}
/**
 * Photos chosen in Google Photos. First POST …/photos/imports:connect; the
 * browser comes back from Google with `storageCredential`. The import then says
 * in `source.pickerUrl` where to choose, and waits for it.
 */
export interface NewPickerImport {
  kind: "picker";
  credential: string;
}
export type NewPhotoImport = NewFolderImport | NewImmichImport | NewTakeoutImport | NewPickerImport;

/** POST …/photos/imports:connect: where to sign in to Google. `returnTo` is a path in the console. */
export interface ConnectPicker {
  returnTo: string;
}

/** GET …/photos/imports/sources: what can be imported from, and what each asks for. */
export interface ImportSourceManifest {
  kind: ImportKind;
  displayName: string;
  fields: StorageManifestField[];
  /** Things a person may choose; off unless they do. */
  options: { key: string; label: string; notes: string }[];
  /** What the key must be allowed to do, and what it may be allowed for more to come along. */
  permissions: { required: string[]; optional: string[] };
  notes: string;
  /** False until this deployment's owner has registered an app for it; left out when that is not known or not needed. */
  available?: boolean;
}

/** POST …/photos/libraries/{lib}/imports:check {kind: "immich", url, apiKey}: what an import would find. */
export interface ImmichCheck {
  version: string;
  /** Whose key it is, by name. */
  user: string;
  /** Null when the key may not count them. */
  photos: number | null;
  videos: number | null;
  albums: number;
  /** Optional permissions the key lacks: what they are for stays behind. */
  missing: string[];
}

/** POST …/photos/imports/{imp}:resume */
export interface ResumeImport {
  /** For an import from a server whose key was erased, or is no longer taken. */
  apiKey?: string;
}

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
  source: { connectionId?: string; folder?: string; url?: string; sharedAlbums?: boolean; /** Whose Google Photos. */ account?: string; /** Open it in a new tab to choose; gone once that is done. */ pickerUrl?: string };
  state: ImportState;
  /** find: looking at what there is; take: adding it; sets: albums and tags. Null when it is not running. */
  phase: "find" | "take" | "sets" | null;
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
