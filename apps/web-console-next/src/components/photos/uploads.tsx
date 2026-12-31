"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronUp, Clock, Loader2, RotateCcw, Trash2, Upload, X, XCircle } from "lucide-react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { plainUnsaid, sayPlain } from "./encryption";
import { ChoiceCards, Meter } from "./page-parts";
import { UPLOAD_TYPES, formatBytes, photosErrorMessage, uploadErrorMessage } from "./photos";
import { allPieces } from "./photo-rules";
import { sendWith } from "./send-file";
import { plural } from "./storage";
import { photosKeys } from "./storage-data";
import { UnlockDialog } from "./unlock";
import { useGateNow, useVault } from "./vault";
import { isOver, UploadQueue, type Target, type UploadItem } from "./upload-queue";

interface Uploads {
  queue: UploadQueue;
  /** Told when photos have arrived, so that a list can show them. */
  onArrive: (fn: (t: Target) => void) => () => void;
}
const Ctx = React.createContext<Uploads | null>(null);

/**
 * Uploads belong to the whole console, not to a page: they go on while one
 * looks at something else, and their panel says how they are doing.
 */
export function UploadsProvider({ children }: { children: React.ReactNode }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const vault = useVault();
  const keys = React.useRef(vault.of);
  keys.current = vault.of;
  const value = React.useMemo<Uploads>(() => {
    const told = new Set<(t: Target) => void>();
    const into = new Map<string, { ids: string[]; done: Promise<Set<string>> }>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last: Target | null = null;
    const tell = () => {
      timer = null;
      if (!last) return;
      for (const fn of told) fn(last);
      void qc.invalidateQueries({ queryKey: [...photosKeys.all(last.orgId), "library", "albums"] });
    };
    return {
      onArrive: (fn) => {
        told.add(fn);
        return () => void told.delete(fn);
      },
      queue: new UploadQueue({
        send: sendWith(client, (id) => keys.current(id)),
        arrived: async (i) => {
          last = i.target;
          const { orgId, albumId } = i.target;
          if (albumId) {
            // Those that arrived together go in together, and each is told how that went.
            let batch = into.get(albumId);
            if (!batch) {
              const ids: string[] = [];
              const done = new Promise((r) => setTimeout(r, 300)).then(async () => {
                into.delete(albumId);
                return new Set((await allPieces(ids, 500, (some) => client.albums.addAssets(orgId, albumId, some))).flatMap((r) => r.refused));
              });
              into.set(albumId, (batch = { ids, done }));
            }
            batch.ids.push(i.asset!.id);
            const refused = await batch.done.catch(() => null);
            if (!refused || refused.has(i.asset!.id)) throw Object.assign(new Error("not in the album"), { code: "not_in_album" });
          }
          // Not a list read again for each of a thousand files.
          timer ??= setTimeout(tell, 1200);
        },
      }),
    };
  }, [client, qc]);
  // Locked: what was going there stops, and can be tried again once it is open.
  React.useEffect(() => value.queue.stop((i) => i.target.keyId !== undefined && vault.byId(i.target.keyId) === null, "library_locked"), [value, vault]);
  // Somebody else signs in, or this one out: nothing more goes in their name.
  React.useEffect(() => () => value.queue.leave(), [value]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <UploadPanel queue={value.queue} />
    </Ctx.Provider>
  );
}

function useUploads(): Uploads {
  const c = React.useContext(Ctx);
  if (!c) throw new Error("useUpload must be used inside <UploadsProvider>");
  return c;
}
const useQueue = (q: UploadQueue) => React.useSyncExternalStore(q.subscribe, q.version, () => 0);

/** What this workspace uploads in this tab, by the ids the API gave. */
export function useUploadsHere() {
  const { queue } = useUploads();
  useQueue(queue);
  const slug = useParams<{ orgSlug?: string }>()?.orgSlug;
  const now = queue.items().filter((i) => !isOver(i));
  return {
    // One that failed is tried again from the panel.
    going: new Set(queue.items().filter((i) => i.target.slug === slug && (!isOver(i) || i.state === "failed")).map((i) => i.uploadId).filter((id) => id !== undefined)),
    busy: now.length > 0,
    add: (files: File[], target: Target) => queue.add(files, slug ? { ...target, slug } : target),
  };
}

/** Before the first photo goes in the clear, from somebody who also has encrypted ones. */
export function PlainDialog({ name, onClose, onYes }: { /** Of the library; null while nothing is asked. */ name: string | null; onClose: () => void; onYes: () => void }) {
  return (
    <ConfirmDialog
      open={name !== null}
      onOpenChange={(on) => !on && onClose()}
      title={`${name ?? "This library"} is not encrypted`}
      description="PixelRoll and the services your photos are stored on can see what you add to it. If you expected this library to be encrypted, stop here: the server may be showing you another one. You are asked once for each library, and again if its name changes."
      confirmLabel="Add them without encryption"
      onConfirm={onYes}
    />
  );
}

/** Which library, where some are encrypted and some are not. */
function WhichLibrary({ libraries, onClose, onChoose }: { libraries: PhotosLibrary[]; onClose: () => void; onChoose: (l: PhotosLibrary) => void }) {
  const [id, setId] = React.useState("");
  const chosen = libraries.find((l) => l.id === id);
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Which library?</DialogTitle>
          <DialogDescription>Not all of yours are encrypted.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (chosen) onChoose(chosen);
          }}
        >
          <ChoiceCards legend="Add the photos to" name="upload-library" value={id} onChange={setId} choices={libraries.map((l) => ({ value: l.id, label: l.name, help: l.encryption ? "Encrypted: only those with the passphrase can see them." : "Not encrypted: PixelRoll and the services they are stored on can see them." }))} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!chosen}>
              Upload
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A button that takes files, and `open` for another way to it. Files dropped on
 * the page are taken too. They go to the first of `to`; where some of these are
 * encrypted and some are not, the person says which.
 */
export function useUpload({ orgId, to, albumId, onArrive }: { orgId: string; to: PhotosLibrary[]; albumId?: string; onArrive: () => void }) {
  const { queue, onArrive: listen } = useUploads();
  const input = React.useRef<HTMLInputElement>(null);
  const arrive = React.useRef(onArrive);
  arrive.current = onArrive;
  const ids = to.map((l) => l.id).join();
  const slug = useParams<{ orgSlug?: string }>()?.orgSlug;
  React.useEffect(() => listen((t) => ids.split(",").includes(t.libraryId) && arrive.current()), [listen, ids]);
  const { toast } = useToast();
  const gateNow = useGateNow();
  // Files a person has chosen, while something is asked about them.
  const [asking, setAsking] = React.useState<{ what: "which" } & { files: File[] } | { what: "key" | "plain"; files: File[]; library: PhotosLibrary } | null>(null);
  const add = (files: File[], library: PhotosLibrary, keyId?: string) => queue.add(files, { orgId, libraryId: library.id, libraryName: library.name, ...(albumId ? { albumId } : {}), ...(slug ? { slug } : {}), ...(keyId ? { keyId } : {}) });
  const send = (files: File[], library: PhotosLibrary) => {
    const gate = gateNow(library);
    setAsking(null);
    if (gate.at === "plain") return plainUnsaid(library.id, library.name) ? setAsking({ what: "plain", files, library }) : add(files, library);
    if (gate.at === "open") return add(files, library, gate.key.keyId);
    if (gate.at === "locked") return setAsking({ what: "key", files, library });
    toast({ kind: "error", title: "Nothing was uploaded", description: uploadErrorMessage("encryption_doubtful") });
  };
  const mixed = to.some((l) => gateNow(l).at !== "plain");
  const take = (files: File[]) => {
    if (!to[0] || files.length === 0) return;
    if (to.length > 1 && mixed) setAsking({ what: "which", files });
    else send(files, to[0]);
  };
  const drop = !to[0] ? "" : to.length > 1 ? (mixed ? "Drop photos to upload them" : `Drop photos to add them to ${to[0].name}`) : `Drop photos to add them to ${to[0].name}${to[0].encryption ? ", encrypted" : ""}`;
  return {
    open: () => input.current?.click(),
    button: (
      <>
        <input
          ref={input}
          type="file"
          multiple
          accept={UPLOAD_TYPES}
          className="hidden"
          aria-hidden
          tabIndex={-1}
          data-testid="upload-input"
          onChange={(e) => {
            take(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <Button disabled={!to[0]} onClick={() => input.current?.click()}>
          <Upload aria-hidden /> Upload
        </Button>
        {to[0] && <DropZone text={drop} onFiles={take} />}
        {asking?.what === "which" && (
          <WhichLibrary
            libraries={to}
            onClose={() => setAsking(null)}
            onChoose={(l) => {
              // The choice said that it is not encrypted.
              if (!l.encryption) sayPlain(l.id, l.name);
              send(asking.files, l);
            }}
          />
        )}
        <PlainDialog
          name={asking?.what === "plain" ? asking.library.name : null}
          onClose={() => setAsking(null)}
          onYes={() => {
            if (asking?.what !== "plain") return;
            sayPlain(asking.library.id, asking.library.name);
            send(asking.files, asking.library);
          }}
        />
        {asking?.what === "key" && <UnlockDialog orgId={orgId} library={asking.library} onClose={() => setAsking(null)} onOpen={() => add(asking.files, asking.library, asking.library.encryption!.keyId)} />}
      </>
    ),
  };
}

const holdsFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** The whole window takes files while this is on the page. */
function DropZone({ text, onFiles }: { /** Says where they go. */ text: string; onFiles: (files: File[]) => void }) {
  const [over, setOver] = React.useState(false);
  const take = React.useRef(onFiles);
  take.current = onFiles;
  React.useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!holdsFiles(e)) return;
      depth++;
      setOver(true);
    };
    const move = (e: DragEvent) => holdsFiles(e) && e.preventDefault();
    const leave = (e: DragEvent) => {
      if (holdsFiles(e) && --depth <= 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!holdsFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      take.current(Array.from(e.dataTransfer?.files ?? []).filter((f) => f.size > 0));
    };
    const all = [["dragenter", enter], ["dragover", move], ["dragleave", leave], ["drop", drop]] as const;
    for (const [name, fn] of all) window.addEventListener(name, fn as EventListener);
    return () => {
      for (const [name, fn] of all) window.removeEventListener(name, fn as EventListener);
    };
  }, []);
  if (!over) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-background/85 text-lg font-semibold">
      <Upload className="mr-3 h-6 w-6 shrink-0 text-primary" /> <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
    </div>
  );
}

const why = (i: UploadItem) => uploadErrorMessage(i.code, i.maxBytes);
const MARK: Record<UploadItem["state"], { icon: typeof Clock; tone: string; text: string }> = {
  waiting: { icon: Clock, tone: "text-muted-foreground", text: "Waiting" },
  reading: { icon: Loader2, tone: "text-primary motion-safe:animate-spin", text: "Getting it ready" },
  sending: { icon: Loader2, tone: "text-primary motion-safe:animate-spin", text: "Uploading" },
  checking: { icon: Loader2, tone: "text-primary motion-safe:animate-spin", text: "Checking the copy" },
  added: { icon: CheckCircle2, tone: "text-success-text", text: "Uploaded" },
  already: { icon: CheckCircle2, tone: "text-muted-foreground", text: "Already in the library" },
  trashed: { icon: Trash2, tone: "text-warning-text", text: "In the trash" },
  failed: { icon: XCircle, tone: "text-destructive-text", text: "Failed" },
  cancelled: { icon: X, tone: "text-muted-foreground", text: "Cancelled" },
};
/** A thousand rows help nobody: first what needs a person, then what is going on. */
const ROWS = 60;
const FIRST: UploadItem["state"][] = ["failed", "trashed", "sending", "reading", "checking", "waiting", "added", "already", "cancelled"];

function UploadPanel({ queue }: { queue: UploadQueue }) {
  useQueue(queue);
  const { client } = useSession();
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  /** Nobody has said yet that this library is right without encryption. */
  const [plain, setPlain] = React.useState<Target | null>(null);
  // Files of another workspace are not named here, nor anything done about them.
  const slug = useParams<{ orgSlug?: string }>()?.orgSlug;
  const here = (i: UploadItem) => i.target.slug === slug;
  const items = queue.items().filter(here);
  const t = queue.totals(here);
  const busy = items.some((i) => !isOver(i));
  const elsewhere = queue.items().some((i) => !here(i) && !isOver(i));
  const any = busy || elsewhere;

  React.useEffect(() => {
    if (!any) return;
    // The browser asks in its own words before the page is left.
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [any]);

  if (items.length === 0)
    return elsewhere ? (
      <p role="status" className="fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] z-40 flex items-center gap-2 rounded-xl border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-xl sm:left-auto sm:right-4 md:bottom-4">
        <Loader2 aria-hidden className="h-4 w-4 text-primary motion-safe:animate-spin" /> Uploads to another workspace go on
      </p>
    ) : null;
  const trashed = items.filter((i) => i.state === "trashed" && i.asset);
  const restore = async () => {
    const byOrg = new Map<string, string[]>();
    for (const i of trashed) byOrg.set(i.target.orgId, [...(byOrg.get(i.target.orgId) ?? []), i.asset!.id]);
    let n = 0;
    const r = await wrap(async () => {
      for (const [orgId, ids] of byOrg) {
        const { changed } = await client.photoLibrary.restore(orgId, ids);
        n += changed.length;
        queue.restored(changed);
      }
    });
    if (r.ok) toast({ kind: "success", title: `${plural(n, "photo")} restored` });
    else toast({ kind: "error", title: "Could not restore them", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
  };
  const title = busy ? `Uploading ${Math.min(t.over + 1, t.files)} of ${t.files.toLocaleString("en-US")}` : t.by.failed ? `${plural(t.by.failed, "file")} could not be uploaded` : t.by.trashed ? `${plural(t.by.trashed, "photo")} ${t.by.trashed === 1 ? "is" : "are"} in the trash` : t.files === 0 ? "Upload cancelled" : t.by.added ? `${plural(t.by.added, "photo")} uploaded` : "Already in your library";
  const rows = [...items].sort((a, b) => FIRST.indexOf(a.state) - FIRST.indexOf(b.state)).slice(0, ROWS);

  return (
    <section aria-label="Uploads" className="fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] z-40 rounded-xl border bg-popover text-popover-foreground shadow-xl sm:left-auto sm:right-4 sm:w-96 md:bottom-4">
      <header className="flex items-center gap-1 p-2 pl-4">
        <p role="status" className="min-w-0 flex-1 truncate text-sm font-medium">
          {title}
        </p>
        <Button variant="ghost" size="icon" className="h-9 w-9" aria-expanded={open} aria-controls="upload-list" aria-label={open ? "Hide the files" : "Show the files"} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown /> : <ChevronUp />}
        </Button>
        <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={busy ? "Cancel uploads" : "Close"} onClick={() => (busy ? setAsking(true) : queue.clear(here))}>
          <X />
        </Button>
      </header>
      {busy && (
        <div className="space-y-1 px-4 pb-3">
          <Meter share={t.bytes ? t.sent / t.bytes : 0} label="Uploaded so far" tone="primary" />
          <p className="text-xs tabular-nums text-muted-foreground">
            {formatBytes(t.sent)} of {formatBytes(t.bytes)}
          </p>
        </div>
      )}
      {!busy && t.by.already > 0 && t.by.added > 0 && <p className="px-4 pb-3 text-xs text-muted-foreground">{plural(t.by.already, "photo")} already in your library.</p>}
      {trashed.length > 0 && (
        <div className="flex items-center gap-3 border-t px-4 py-3 text-sm">
          <p className="flex-1">
            You had {trashed.length === 1 ? "one of these" : `${trashed.length} of these`} before and moved {trashed.length === 1 ? "it" : "them"} to the trash.
          </p>
          <Button variant="outline" size="sm" onClick={() => void restore()}>
            Restore
          </Button>
        </div>
      )}
      {t.by.failed > 0 && !busy && (
        <div className="flex items-center gap-3 border-t px-4 py-3 text-sm">
          <p className="flex-1">{why(items.find((i) => i.state === "failed")!)}</p>
          <Button variant="outline" size="sm" onClick={() => {
              const unsaid = items.find((i) => i.state === "failed" && i.code === "plain_unsaid");
              if (unsaid) setPlain(unsaid.target);
              else queue.retry(here);
            }}>
            <RotateCcw aria-hidden /> Try again
          </Button>
        </div>
      )}
      {open && (
        <ul id="upload-list" tabIndex={0} aria-label="Files" className="max-h-64 divide-y overflow-y-auto border-t text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          {rows.map((i) => {
            const { icon: Icon, tone, text } = MARK[i.state];
            return (
              <li key={i.id} className="flex items-center gap-3 px-4 py-2">
                <Icon className={cn("h-4 w-4 shrink-0", tone)} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate">{i.file.name}</p>
                  <p className="text-xs text-muted-foreground">{i.state === "failed" ? why(i) : i.state === "sending" && i.bytes > 0 ? `${formatBytes(i.bytes)} of ${formatBytes(i.file.size)}` : i.state === "reading" && i.bytes > 0 ? `${text}, ${Math.floor((100 * i.bytes) / i.file.size)}%` : text}</p>
                </div>
                {!isOver(i) && (
                  <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label={`Cancel ${i.file.name}`} onClick={() => queue.cancel((x) => x.id === i.id)}>
                    <X />
                  </Button>
                )}
              </li>
            );
          })}
          {items.length > ROWS && <li className="px-4 py-2 text-xs text-muted-foreground">And {(items.length - ROWS).toLocaleString("en-US")} more.</li>}
        </ul>
      )}
      <PlainDialog
        name={plain ? (plain.libraryName ?? "This library") : null}
        onClose={() => setPlain(null)}
        onYes={() => {
          if (!plain) return;
          sayPlain(plain.libraryId, plain.libraryName ?? "");
          queue.retry(here);
        }}
      />
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Cancel the uploads?" description={`${plural(t.files - t.over, "file")} would not be uploaded. What is uploaded already stays, and one that is almost there may still arrive.`} cancelLabel="Keep uploading" confirmLabel="Cancel uploads" onConfirm={() => queue.cancel(here)} />
    </section>
  );
}
