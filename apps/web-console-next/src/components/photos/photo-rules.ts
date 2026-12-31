// What may be done with chosen photos, and by whom. No React. The API decides
// either way; this is so that nobody is offered what it will refuse.

import type { PhotoAsset, PhotosLibrary } from "@saas/contracts/photos";
import { plural } from "./storage";

export type PhotoView = "all" | "favourites" | "archive" | "locked" | "trash" | "album" | "search" | "partner";

export type PhotoAct = "favourite" | "unfavourite" | "archive" | "unarchive" | "lock" | "unlock" | "tag" | "stack" | "unstack" | "adjust" | "edit" | "download" | "trash" | "restore" | "erase" | "album" | "send" | "share" | "leaveAlbum" | "cover";

export interface Who {
  userId: string;
  libraries: Pick<PhotosLibrary, "id" | "role">[];
}

const roleIn = (a: PhotoAsset, who: Who) => who.libraries.find((l) => l.id === a.libraryId)?.role;
/** Their own, or in a library they may add to and change. */
export const mayEdit = (a: PhotoAsset, who: Who): boolean => a.ownerId === who.userId || roleIn(a, who) === "owner" || roleIn(a, who) === "editor";
/** What cannot be undone: only for who added it, and the library's owner. */
export const mayErase = (a: PhotoAsset, who: Who): boolean => a.ownerId === who.userId || roleIn(a, who) === "owner";
/** Theirs to see as their own: the library it is in is one of theirs. */
export const isTheirs = (a: PhotoAsset, who: Who): boolean => a.ownerId === who.userId || roleIn(a, who) !== undefined;

/** Which photos of those chosen an act is for. */
export function fits(act: PhotoAct, a: PhotoAsset, who: Who): boolean {
  switch (act) {
    case "erase":
      return a.trashedAt !== null && mayErase(a, who);
    case "restore":
      return a.trashedAt !== null && mayEdit(a, who);
    case "lock":
    case "unlock":
      return a.ownerId === who.userId && (a.visibility === "locked") === (act === "unlock");
    case "archive":
    case "unarchive":
      return mayEdit(a, who) && a.visibility === (act === "archive" ? "timeline" : "archive");
    case "favourite":
    case "unfavourite":
      return mayEdit(a, who) && a.favourite === (act === "unfavourite");
    case "send":
      // Out of the locked ones first: they are not to be shared by mistake.
      return a.trashedAt === null && a.visibility !== "locked";
    case "download":
    case "leaveAlbum":
    case "cover":
      return a.trashedAt === null;
    case "share":
      // Whoever opens a link has no key for an encrypted one.
      return !a.encrypted && fits("album", a, who);
    case "album":
      // Only their own go to others, and a locked one to nobody.
      return a.trashedAt === null && a.visibility !== "locked" && mayEdit(a, who);
    case "unstack":
      return a.stack !== null && mayEdit(a, who);
    case "adjust":
      // The server cannot read an encrypted one, and the edited picture would lie beside it for all to read.
      return a.kind !== "video" && a.playback === null && !a.encrypted && a.trashedAt === null && mayEdit(a, who);
    case "stack":
    case "trash":
    case "edit":
    case "tag":
      return a.trashedAt === null && mayEdit(a, who);
  }
}

/** For one photo at a time. */
const ONE: PhotoAct[] = ["adjust", "edit", "cover"];

/** What to offer for chosen photos: `first` as buttons, the rest in a menu. `send` needs a browser with a share drawer, so it has to be let in. */
export function actsFor(view: PhotoView, chosen: PhotoAsset[], who: Who, without: PhotoAct[] = ["send"]): { first: PhotoAct[]; rest: PhotoAct[] } {
  const any = (act: PhotoAct) => !without.includes(act) && chosen.some((a) => fits(act, a, who));
  const only = (acts: PhotoAct[]) => acts.filter((a) => any(a) && (a !== "stack" || (chosen.length > 1 && chosen.length <= 100)) && (!ONE.includes(a) || chosen.length === 1));
  if (view === "trash") return { first: only(["restore", "erase"]), rest: [] };
  const like: PhotoAct = any("favourite") ? "favourite" : "unfavourite";
  if (view === "locked") return { first: only(["unlock", "trash"]), rest: only(["adjust", "download", like, "tag", "edit"]) };
  return {
    first: only([like, "adjust", "album", ...(any("send") ? (["send"] as const) : (["share"] as const)), ...(view === "archive" ? (["unarchive"] as const) : []), "trash"]),
    rest: only([...(any("send") ? (["share"] as const) : []), "download", "tag", "edit", "stack", "unstack", ...(view === "archive" ? [] : (["archive", "unarchive"] as const)), "lock", ...(view === "album" ? (["cover", "leaveAlbum"] as const) : [])]),
  };
}

export const ACT_LABEL: Record<PhotoAct, string> = {
  favourite: "Add to favourites",
  unfavourite: "Remove from favourites",
  archive: "Move to archive",
  unarchive: "Move out of archive",
  lock: "Lock",
  unlock: "Unlock",
  tag: "Add tags",
  stack: "Show as one stack",
  unstack: "Take apart the stack",
  adjust: "Edit",
  edit: "Edit date and details",
  download: "Download",
  trash: "Move to trash",
  restore: "Restore",
  erase: "Delete for good",
  album: "Add to album",
  send: "Share",
  share: "Share with a link",
  leaveAlbum: "Remove from this album",
  cover: "Make album cover",
};

/** "12 photos moved to the trash", and what was left. */
export function doneText(act: PhotoAct, done: number, left: number): string {
  const what = plural(done, "photo");
  const said: Partial<Record<PhotoAct, string>> = {
    favourite: `${what} added to favourites`,
    unfavourite: `${what} removed from favourites`,
    archive: `${what} moved to the archive`,
    unarchive: `${what} back in your timeline`,
    lock: `${what} locked`,
    unlock: `${what} unlocked`,
    trash: `${what} moved to the trash`,
    restore: `${what} restored`,
    erase: `${what} deleted`,
    tag: `Tags added to ${what}`,
  };
  const text = said[act] ?? what;
  return left > 0 ? `${text}. ${left === 1 ? "1 is" : `${left} are`} not yours to change.` : text;
}

/**
 * So many at a time, one call after another. When one fails after others were
 * done, `error` says so beside what was done: it is not undone by that.
 */
export async function inPieces<T, R>(all: T[], size: number, work: (some: T[]) => Promise<R>): Promise<{ done: R[]; error: unknown }> {
  const done: R[] = [];
  for (let i = 0; i < all.length; i += size) {
    try {
      done.push(await work(all.slice(i, i + size)));
    } catch (error) {
      if (done.length === 0) throw error;
      return { done, error };
    }
  }
  return { done, error: null };
}
/** For what can simply be tried again from the start. */
export async function allPieces<T, R>(all: T[], size: number, work: (some: T[]) => Promise<R>): Promise<R[]> {
  const { done, error } = await inPieces(all, size, work);
  if (error) throw error;
  return done;
}
