"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PhotoAsset } from "@saas/contracts/photos";
import { openMetadata } from "@saas/sdk";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { EditDialog } from "./edit-dialog";
import { EraseDialog, lockedIn, lockedText } from "./erase-dialog";
import { photosErrorMessage } from "./photos";
import { doneText, fits, inPieces, mayEdit, type PhotoAct, type Who } from "./photo-rules";
import type { PhotoSource } from "./photo-source";
import { LockedError, safeType } from "./encryption";
import { saveBlob } from "./save-file";
import { named } from "./send";
import { plural } from "./storage";
import { photosKeys } from "./storage-data";
import { TagDialog } from "./tag-dialog";
import { useReadFile } from "./use-read-file";
import { useVault } from "./vault";

/** Read when somebody edits a photo, and not before. */
const PhotoEditor = React.lazy(() => import("./photo-editor").then((m) => ({ default: m.PhotoEditor })));

type Asking = { act: "erase" | "tag" | "adjust" | "edit" | "lock"; photos: PhotoAsset[] } | null;

export interface PhotoActions {
  /** Does it, or asks first. Photos it is not for are left alone. */
  act: (act: PhotoAct, photos: PhotoAsset[]) => void;
  busy: string | null;
  who: Who;
  /** Acts this page does not offer. */
  without?: PhotoAct[];
  /** Dialogs that ask; put it on the page once. */
  dialogs: React.ReactNode;
}

/** What was done, and that it stopped before the end if it did. */
const said = (text: string, error: unknown): { kind: "success" | "warning"; title: string; description?: string } =>
  error ? { kind: "warning", title: `${text}, then it stopped`, description: `The rest is as it was. ${photosErrorMessage((error as { code?: string }).code, "Try again in a moment.")}` } : { kind: "success", title: text };

/**
 * What can be done with photos, the same for one that is open and for many
 * that are chosen. What changed is told to the source at once, so the page is
 * right without reading it all again.
 */
export function usePhotoActions({ orgId, source, who, onDone }: { orgId: string; source: PhotoSource; who: Who; onDone?: (act: PhotoAct, ids: string[]) => void }): PhotoActions {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const read = useReadFile(orgId);
  const vault = useVault();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<Asking>(null);

  const finish = React.useCallback(
    (act: PhotoAct, ids: string[]) => {
      void qc.invalidateQueries({ queryKey: [...photosKeys.all(orgId), "library"] });
      onDone?.(act, ids);
    },
    [onDone, orgId, qc],
  );
  const attempt = React.useCallback(
    async (label: string, work: () => Promise<void>) => {
      setBusy(label);
      const r = await wrap(work);
      setBusy(null);
      if (!r.ok) toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code === "forbidden" ? "" : r.error.code, "You may not do that.") });
    },
    [toast],
  );

  const run = React.useCallback(
    (act: PhotoAct, photos: PhotoAsset[], sure = false) => {
      const mine = photos.filter((a) => fits(act, a, who));
      const left = act === "favourite" || act === "unfavourite" ? photos.filter((a) => !mayEdit(a, who)).length : 0;
      const ids = mine.map((a) => a.id);
      if (ids.length === 0) return;
      const library = client.photoLibrary;
      const say = (done: number, refused: number, error: unknown, undo?: () => void) => toast({ ...said(doneText(act, done, refused + left), error), ...(undo ? { action: { label: "Undo", onClick: undo } } : {}) });
      const change = async (patch: Parameters<typeof library.update>[2]) => {
        const { done: all, error } = await inPieces(ids, 500, (some) => library.update(orgId, some, patch));
        const assets = all.flatMap((r) => r.assets);
        source.patch(assets);
        say(assets.length, all.flatMap((r) => r.refused).length, error);
        finish(act, assets.map((a) => a.id));
      };
      const moved = async (how: "trash" | "restore" | "deleteForever", undo: boolean) => {
        const { done: all, error } = await inPieces(ids, how === "deleteForever" ? 100 : 500, (some) => library[how](orgId, some));
        const changed = all.flatMap((r) => r.changed);
        source.remove(changed);
        const back = () =>
          void attempt("Restoring", async () => {
            const { done, error: stopped } = await inPieces(changed, 500, (some) => library.restore(orgId, some));
            await source.reload();
            toast(said(doneText("restore", done.flatMap((r) => r.changed).length, 0), stopped));
            finish("restore", changed);
          });
        say(changed.length, all.flatMap((r) => r.refused).length, error, undo && changed.length ? back : undefined);
        finish(act, changed);
      };
      switch (act) {
        case "favourite":
        case "unfavourite":
          return void attempt("Saving", () => change({ favourite: act === "favourite" }));
        case "archive":
        case "unarchive":
        case "unlock":
          return void attempt("Saving", () => change({ visibility: act === "archive" ? "archive" : "timeline" }));
        case "lock":
          if (!sure) return setAsking({ act, photos: mine });
          return void attempt("Saving", () => change({ visibility: "locked" }));
        case "trash":
          return void attempt("Moving to the trash", () => moved("trash", true));
        case "restore":
          return void attempt("Restoring", () => moved("restore", false));
        case "erase":
        case "tag":
        case "adjust":
        case "edit":
          return setAsking({ act, photos: mine });
        case "stack":
          return void attempt("Saving", async () => {
            await library.createStack(orgId, ids);
            await source.reload();
            toast({ kind: "success", title: `${plural(ids.length, "photo")} shown as one` });
            finish(act, ids);
          });
        case "unstack":
          return void attempt("Saving", async () => {
            for (const id of new Set(mine.map((a) => a.stack!.id))) await library.deleteStack(orgId, id);
            await source.reload();
            toast({ kind: "success", title: "Each photo is shown by itself again" });
            finish(act, ids);
          });
        case "download":
          return void attempt("Preparing the download", async () => {
            // Encrypted ones are opened here, each a file of its own; no server could put them in a ZIP.
            const sealed = mine.filter((a) => a.encrypted);
            for (const [i, a] of sealed.entries()) {
              if (sealed.length > 1) setBusy(`Downloading photo ${i + 1} of ${sealed.length}`);
              const key = vault.byId(a.encrypted!.keyId);
              if (!key) throw new LockedError("locked");
              const said = a.encrypted!.metadata ? await openMetadata(key, a.encrypted!.fileId, a.encrypted!.metadata) : {};
              saveBlob(await read(a, "original", { type: safeType(said.mime) }), said.name ?? "photo");
            }
            const open = mine.filter((a) => !a.encrypted);
            if (open.length === 0) return;
            if (open.length === 1) return saveBlob(await client.photos.file(orgId, open[0]!.id, open[0]!.edit ? "full" : "original"), open[0]!.edit ? named(open[0]!.originalName ?? "photo", open[0]!.edit.mime) : (open[0]!.originalName ?? "photo"));
            const { archives } = await library.planDownload(orgId, { assetIds: open.map((a) => a.id) });
            for (const [i, a] of archives.entries()) {
              if (archives.length > 1) setBusy(`Downloading file ${i + 1} of ${archives.length}`);
              const name = archives.length > 1 ? `Photos ${i + 1}` : "Photos";
              saveBlob(await (await library.downloadArchive(orgId, a.assetIds, name)).blob(), `${name}.zip`);
            }
          });
      }
    },
    [attempt, client, finish, orgId, read, source, toast, vault, who],
  );

  const lock = asking?.act === "lock" ? asking.photos : null;
  const it = lock?.length === 1 ? "it" : "them";
  const erase = asking?.act === "erase" ? asking.photos : null;
  const dialogs = (
    <>
      <EraseDialog
        orgId={orgId}
        open={erase !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={erase?.length === 1 ? "Delete this photo for good?" : `Delete ${plural(erase?.length ?? 0, "photo")} for good?`}
        what={`PixelRoll forgets ${erase?.length === 1 ? "it" : "them"} at once.`}
        locked={lockedIn((erase ?? []).map((a) => (a.copies.lockedUntil ? { files: 1, until: a.copies.lockedUntil } : undefined)))}
        confirmLabel="Delete for good"
        onErase={(deleteFilesNow) =>
          attempt("Deleting", async () => {
            const { done: all, error } = await inPieces(erase!.map((a) => a.id), 100, (some) => client.photoLibrary.deleteForever(orgId, some, { deleteFilesNow }));
            const changed = all.flatMap((r) => r.changed);
            source.remove(changed);
            const told = said(doneText("erase", changed.length, all.flatMap((r) => r.refused).length), error);
            const locked = lockedText(lockedIn(all.map((r) => r.filesLocked)));
            toast({ ...told, ...(locked ? { description: [told.description, locked].filter(Boolean).join(" ") } : {}) });
            finish("erase", changed);
          })
        }
      />
      <ConfirmDialog
        open={lock !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={lock?.length === 1 ? "Move this photo to Locked?" : `Move ${plural(lock?.length ?? 0, "photo")} to Locked?`}
        description={`This takes ${it} out of the timeline, albums, links and search, for everybody. Only you can open Locked, though so can anybody at a computer where you are signed in. If ${it === "it" ? "it is" : "they are"} on a phone too, the phone's own photos app still shows ${it} there.`}
        confirmLabel="Move to Locked"
        destructive={false}
        onConfirm={() => run("lock", lock!, true)}
      />
      {asking?.act === "tag" && <TagDialog orgId={orgId} photos={asking.photos} onClose={() => setAsking(null)} onDone={(ids) => finish("tag", ids)} />}
      {asking?.act === "adjust" && (
        <React.Suspense fallback={null}>
          <PhotoEditor
            orgId={orgId}
            photo={asking.photos[0]!}
            onClose={() => setAsking(null)}
            onDone={({ asset, edit }, smaller) => {
              source.patch([asset]);
              setAsking(null);
              toast(edit ? { kind: "success", title: smaller ? "Saved, a little smaller: this browser cannot hold all of the photo" : "Saved", description: "Undo all in Edit brings the original back." } : { kind: "success", title: "The original is back" });
              finish("adjust", [asset.id]);
            }}
          />
        </React.Suspense>
      )}
      {asking?.act === "edit" && (
        <EditDialog
          orgId={orgId}
          photo={asking.photos[0]!}
          onClose={() => setAsking(null)}
          onDone={(now) => {
            source.patch([now]);
            if (now.takenAt !== asking.photos[0]!.takenAt) void source.reload();
            finish("edit", [now.id]);
          }}
        />
      )}
    </>
  );
  return { act: React.useCallback((act: PhotoAct, photos: PhotoAsset[]) => run(act, photos), [run]), busy, who, dialogs };
}
