"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronUp, Clock, Loader2, RotateCcw, Trash2, Upload, X, XCircle } from "lucide-react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { Meter } from "./page-parts";
import { UPLOAD_TYPES, formatBytes, photosErrorMessage, uploadErrorMessage } from "./photos";
import { allPieces } from "./photo-rules";
import { sendWith } from "./send-file";
import { plural } from "./storage";
import { photosKeys } from "./storage-data";
import { UnlockDialog } from "./unlock";
import { useGate, useVault } from "./vault";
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

/** A button that takes files, and `open` for another way to it. Files dropped on the page are taken too. */
export function useUpload({ target, into, onArrive }: { target: Target | null; /** The library they go to, which may be encrypted. */ into: PhotosLibrary | undefined; onArrive: () => void }) {
  const { queue, onArrive: listen } = useUploads();
  const input = React.useRef<HTMLInputElement>(null);
  const arrive = React.useRef(onArrive);
  arrive.current = onArrive;
  const library = target?.libraryId;
  const slug = useParams<{ orgSlug?: string }>()?.orgSlug;
  React.useEffect(() => listen((t) => t.libraryId === library && arrive.current()), [listen, library]);
  const { toast } = useToast();
  const gate = useGate(into);
  // Chosen for a library that is locked: they go once it is open.
  const [waiting, setWaiting] = React.useState<File[] | null>(null);
  const add = (files: File[], keyId?: string) => target && queue.add(files, { ...target, ...(slug ? { slug } : {}), ...(keyId ? { keyId } : {}) });
  const take = (files: File[]) => {
    if (!target || files.length === 0) return;
    if (gate.at === "plain") add(files);
    else if (gate.at === "open") add(files, gate.key.keyId);
    else if (gate.at === "locked") setWaiting(files);
    else toast({ kind: "error", title: "Nothing was uploaded", description: uploadErrorMessage("encryption_doubtful") });
  };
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
        <Button disabled={!target} onClick={() => input.current?.click()}>
          <Upload aria-hidden /> Upload
        </Button>
        {target && <DropZone onFiles={take} />}
        {waiting && target && into && <UnlockDialog orgId={target.orgId} library={into} onClose={() => setWaiting(null)} onOpen={() => add(waiting, into.encryption!.keyId)} />}
      </>
    ),
  };
}

const holdsFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** The whole window takes files while this is on the page. */
function DropZone({ onFiles }: { onFiles: (files: File[]) => void }) {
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
      <Upload className="mr-3 h-6 w-6 text-primary" /> Drop photos to upload them
    </div>
  );
}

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
      <p role="status" className="fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+4rem)] z-40 flex items-center gap-2 rounded-xl border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-xl sm:left-auto sm:right-4 md:bottom-4">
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
    <section aria-label="Uploads" className="fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+4rem)] z-40 rounded-xl border bg-popover text-popover-foreground shadow-xl sm:left-auto sm:right-4 sm:w-96 md:bottom-4">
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
          <p className="flex-1">{uploadErrorMessage(items.find((i) => i.state === "failed")!.code)}</p>
          <Button variant="outline" size="sm" onClick={() => queue.retry(here)}>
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
                  <p className="text-xs text-muted-foreground">{i.state === "failed" ? uploadErrorMessage(i.code) : i.state === "sending" && i.bytes > 0 ? `${formatBytes(i.bytes)} of ${formatBytes(i.file.size)}` : i.state === "reading" && i.bytes > 0 ? `${text}, ${Math.floor((100 * i.bytes) / i.file.size)}%` : text}</p>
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
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Cancel the uploads?" description={`${plural(t.files - t.over, "file")} would not be uploaded. What is uploaded already stays, and one that is almost there may still arrive.`} cancelLabel="Keep uploading" confirmLabel="Cancel uploads" onConfirm={() => queue.cancel(here)} />
    </section>
  );
}
