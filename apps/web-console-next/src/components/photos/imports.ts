// Imports in words (PXM). No React, so tests/web-console-next can hold them to it.

import type { PhotosLibrary } from "@saas/contracts/photos";
import type { ImportSourceManifest, ImportItem, ImportItemReason, ImportItemState, ImportKind, ImportProblem, PhotoImport } from "@saas/contracts/photos-imports";
import { plural } from "./storage";

/** What to choose from, the most common first. */
export const IMPORT_KINDS: { value: ImportKind; label: string; help: string }[] = [
  { value: "takeout", label: "Google Takeout", help: "Everything, with albums, dates and places." },
  { value: "picker", label: "Choose from Google Photos", help: "Up to 2,000 at a time." },
  { value: "immich", label: "Another Immich server", help: "Nothing on that server is changed." },
  { value: "folder", label: "A folder on your storage", help: "Shown from there. Nothing is moved or changed." },
];

/** The same with what the server says cannot be used here yet, below the rest. Knowing nothing takes nothing away. */
export function importChoices(sources: Pick<ImportSourceManifest, "kind" | "available">[] | null): { value: ImportKind; label: string; help: string; disabled?: boolean }[] {
  const off = new Set(sources?.filter((s) => s.available === false).map((s) => s.kind));
  return [...IMPORT_KINDS.filter((k) => !off.has(k.value)), ...IMPORT_KINDS.filter((k) => off.has(k.value)).map((k) => ({ ...k, help: "Not available yet", disabled: true }))];
}

/** Where an import takes its photos from, as a title. */
export function importName(i: Pick<PhotoImport, "kind" | "source">, connection: (id: string) => string): string {
  const { connectionId, folder, url, account } = i.source;
  const at = connectionId ? connection(connectionId) : "";
  switch (i.kind) {
    case "immich":
      return `Immich at ${url?.replace(/^https:\/\//, "") ?? "a server"}`;
    case "takeout":
      return `Google Takeout in ${folder ? `${folder} on ${at}` : at}`;
    case "picker":
      return `Google Photos${account ? ` of ${account}` : ""}`;
    default:
      return folder ? `${folder} on ${at}` : `Everything on ${at}`;
  }
}

type Tone = "secondary" | "outline" | "success" | "warning" | "destructive";
export function importStatus(i: Pick<PhotoImport, "state" | "phase" | "problem" | "source">): { label: string; tone: Tone } {
  switch (i.state) {
    case "running":
      if (i.source.pickerUrl) return { label: "Waiting for you to choose", tone: "warning" };
      if (i.problem) return { label: "Waiting", tone: "warning" };
      return { label: i.phase === "take" ? "Adding photos" : i.phase === "sets" ? "Filling albums" : "Looking", tone: "secondary" };
    case "done":
      return { label: "Done", tone: "success" };
    case "failed":
      return { label: "Stopped", tone: "destructive" };
    case "cancelled":
      return { label: "Stopped by you", tone: "outline" };
    case "undoing":
      return { label: "Undoing", tone: "secondary" };
    case "undone":
      return { label: "Undone", tone: "outline" };
  }
}

/** Does it change by itself? Then the page keeps looking. */
export const isGoing = (i: Pick<PhotoImport, "state">): boolean => i.state === "running" || i.state === "undoing";

/** Its numbers in a line: only those there are. */
export function importCounts({ counts: c, state }: Pick<PhotoImport, "counts" | "state">): string {
  const parts = [
    c.added > 0 || c.found === 0 ? `${c.added.toLocaleString("en-US")} added` : null,
    c.waiting ? `${c.waiting.toLocaleString("en-US")} ${state === "running" ? "to go" : "not looked at"}` : null,
    c.duplicate ? `${c.duplicate.toLocaleString("en-US")} here already` : null,
    c.skipped ? `${c.skipped.toLocaleString("en-US")} left out` : null,
    c.failed ? `${c.failed.toLocaleString("en-US")} failed` : null,
    c.undone ? `${c.undone.toLocaleString("en-US")} in the trash` : null,
  ].filter((p) => p !== null);
  return parts.length ? parts.join(", ") : "Nothing added";
}

/** How much of what was found is dealt with; null while that is not known. */
export function importShare({ counts: c, phase, state }: Pick<PhotoImport, "counts" | "phase" | "state">): number | null {
  if (state !== "running" || phase !== "take" || c.found === 0) return null;
  return 1 - c.waiting / c.found;
}

/** Why it waits or stopped, and what a person can do. */
export const IMPORT_PROBLEM: Record<ImportProblem, string> = {
  library_forbidden: "You can no longer add photos to this library. Ask its owner.",
  not_a_manager: "Only an owner or admin of this workspace can read folders on its storage, and you no longer are one.",
  connection_removed: "The storage these photos are on was removed from PixelRoll.",
  connection_paused: "The storage these photos are on is paused. Resume it on the Storage page.",
  storage_unavailable: "Your storage does not answer now.",
  encryption_required: "This library is encrypted, so photos can only be added in an app, which encrypts them first.",
  storage_full: "Your storage is full. Free some space, raise its limit or add another.",
  no_writable_storage: "There is no storage PixelRoll may write to. Add some, or let it write to one you have.",
  source_unavailable: "The place these photos come from does not answer now.",
  source_refused: "The sign-in or key for these photos is no longer taken.",
  key_needed: "The server's API key was erased when this import ended. Type it again to go on.",
  selection_expired: "Nothing was chosen in time, or Google has ended the selection. Start a new import to choose again.",
  internal_error: "Something went wrong on our side. What was added stays.",
};

/** Why a file was left out. */
export const IMPORT_REASON: Record<ImportItemReason, string> = {
  in_library: "Already in this library",
  in_trash: "In this library's trash",
  trashed_there: "Deleted where it comes from",
  in_use: "Belongs to another library",
  not_added: "Could not be added to this library",
  not_yours: "Belongs to someone else on that server",
  unsupported_type: "Not a type PixelRoll can show",
  damaged: "Damaged: get this file again",
  not_takeout: "No Google Photos in this file",
  empty: "The file is empty",
  source_gone: "No longer there",
  source_changed: "Changed while it was being read",
  source_unavailable: "Could not be fetched",
  scope_insufficient: "PixelRoll may not read it",
  storage_unavailable: "Your storage did not take it",
  too_large: "Too large for your storage. Add storage that takes larger files",
  internal_error: "Something went wrong on our side",
};

export const ITEM_STATE: Record<ImportItemState, { label: string; tone: Tone }> = {
  pending: { label: "To go", tone: "outline" },
  added: { label: "Added", tone: "success" },
  duplicate: { label: "Here already", tone: "secondary" },
  skipped: { label: "Left out", tone: "warning" },
  failed: { label: "Failed", tone: "destructive" },
  undone: { label: "In the trash", tone: "outline" },
};

/** The lists a person can look at, those with something in them. What was left out comes first: it is what they came for. */
export function itemFilters(c: PhotoImport["counts"]): { state: ImportItemState; label: string; n: number }[] {
  const all: [ImportItemState, number][] = [["failed", c.failed], ["skipped", c.skipped], ["added", c.added], ["duplicate", c.duplicate], ["undone", c.undone], ["pending", c.waiting]];
  return all.filter(([, n]) => n > 0).map(([state, n]) => ({ state, label: ITEM_STATE[state].label, n }));
}

export const itemReason = (i: Pick<ImportItem, "reason">): string | null => (i.reason ? IMPORT_REASON[i.reason] : null);

/** What can be done with it now. */
export function importActs(i: Pick<PhotoImport, "state" | "kind" | "counts" | "problem">): { stop: boolean; resume: boolean; undo: boolean } {
  const over = i.state === "done" || i.state === "failed" || i.state === "cancelled";
  // A selection in Google Photos ends with its import.
  const again = i.kind === "picker" ? i.state !== "done" && i.problem !== "selection_expired" : true;
  return { stop: i.state === "running", resume: over && again && (i.state !== "done" || i.counts.failed > 0), undo: over && i.counts.added > 0 };
}

/** What undoing does, before it is done. */
export const undoText = (i: Pick<PhotoImport, "kind" | "counts">): string =>
  `${plural(i.counts.added, "photo goes", "photos go")} to the trash, where you can take them back for 30 days. ${i.kind === "folder" ? "The files stay in their folder, unchanged." : "Nothing changes where they came from."} Albums and tags it made stay, without these photos.`;

/**
 * The libraries an import can go into: those the person may add to, but for
 * encrypted ones, whose photos are encrypted in an app before they are sent.
 */
export const importable = <L extends Pick<PhotosLibrary, "role" | "encryption">>(all: L[]): L[] => all.filter((l) => l.role !== "viewer" && !l.encryption);

/** Where what was chosen in Google goes: never into another library than the one the person said. */
export const libraryFor = (libraries: Pick<PhotosLibrary, "id">[], asked: string | null): string | null =>
  (asked === null ? libraries[0] : libraries.find((l) => l.id === asked))?.id ?? null;

/** What Google sent the browser back with, for the import page. */
export function readGoogleReturn(search: string): { credential: string; library: string | null } | { error: string } | null {
  const q = new URLSearchParams(search);
  if (q.get("provider") !== "google-photos") return null;
  const credential = q.get("storageCredential") ?? "";
  const library = q.get("library");
  if (/^isc_[0-9a-f]{32}$/.test(credential)) return { credential, library };
  switch (q.get("connectError")) {
    case "denied":
      return { error: "You did not let PixelRoll see the photos you choose. Nothing was imported." };
    case "scope":
      return { error: "Google was asked for access to the photos you choose, and that was not given. Try again and leave the box ticked." };
    default:
      return { error: "The sign-in to Google did not work. Try again." };
  }
}
