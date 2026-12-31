"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowLeft, ChevronLeft, ChevronRight, Info, Loader2, MoreVertical, Play, Square, ZoomIn, ZoomOut } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { ACT_ICON } from "./act-icons";
import { kindOf, photoName, takenText } from "./describe";
import { usePhotoDetail } from "./edit-dialog";
import { step, type GridPlace } from "./grid-layout";
import { LoadError } from "./page-parts";
import { PhotoDetails } from "./photo-details";
import { useSource } from "./photo-grid";
import { safeType } from "./encryption";
import { PhotoImage, pictureOf } from "./photo-image";
import { ACT_LABEL, actsFor, type PhotoAct, type PhotoView } from "./photo-rules";
import type { PhotoSource } from "./photo-source";
import { formatBytes } from "./photos";
import { usePhotosQuery } from "./storage-data";
import { UnlockNotice } from "./unlock";
import { useReadFile } from "./use-read-file";
import { useSealed, useVault, useBare } from "./vault";
import type { PhotoActions } from "./use-photo-actions";

const INFO = "pixelroll.viewer.info";
const readInfo = () => {
  try {
    return localStorage.getItem(INFO) === "1" && window.innerWidth >= 1024;
  } catch {
    return false;
  }
};

/**
 * One photo over the whole window, with the ones before and after it in the
 * list it was opened from. Arrow keys and a swipe go through them, Escape
 * goes back to the list, to the photo that was last open.
 */
export function PhotoViewer({ orgId, slug, source, view, assetId, onGo, onClose, actions, side }: { orgId: string; slug: string; source: PhotoSource; view: PhotoView; assetId: string; onGo: (assetId: string) => void; onClose: () => void; actions: PhotoActions; /** More beside the photo, as what people say of it in an album. */ side?: (asset: PhotoAsset) => React.ReactNode }) {
  useSource(source);
  const { client } = useSession();
  const detail = usePhotoDetail(orgId, assetId);
  const listed = source.find(assetId);
  const opened = (listed && source.at(listed)) ?? detail.data;
  // One from inside a stack is where its stack is.
  const place = listed ?? (opened?.stack ? source.find(opened.stack.primaryAssetId) : null);
  const [info, setInfo] = React.useState(readInfo);
  const [zoom, setZoom] = React.useState(false);
  const [moving, setMoving] = React.useState(false);
  const stage = React.useRef<HTMLDivElement>(null);
  const stack = usePhotosQuery(orgId, ["library", "stack", opened?.stack?.id ?? null], () => client.photoLibrary.stack(orgId, opened!.stack!.id), { enabled: Boolean(opened?.stack) });

  // Opened from its address: find what is around it.
  const loaded = detail.data;
  const status = source.status();
  React.useEffect(() => {
    if (!place && loaded && status === "ready") void source.locate(loaded);
    // Only when another photo is opened, not each time the list is read on.
  }, [loaded?.id, status, source]);

  React.useEffect(() => {
    setZoom(false);
    setMoving(false);
  }, [assetId]);

  const sections = source.sections();
  const [before, after] = place ? [step(sections, place, -1), step(sections, place, 1)] : [null, null];
  React.useEffect(() => {
    // Read on before the end is reached.
    if (place) void source.ensure(place.section, place.index + 30, place.index).catch(() => undefined);
    for (const p of [before, after]) if (p && !source.at(p)) void source.ensure(p.section, p.index + 1, p.index).catch(() => undefined);
  }, [assetId, place?.section, place?.index, source]);

  const shown = React.useRef<string | null>(assetId);
  React.useEffect(() => {
    shown.current = assetId;
    return () => void (shown.current = null);
  }, [assetId]);
  const go = React.useCallback(
    async (to: GridPlace | null) => {
      if (!to) return;
      const from = shown.current;
      if (!source.at(to)) await source.ensure(to.section, to.index + 1, to.index).catch(() => undefined);
      const a = source.at(to);
      // Closed, or gone on from, while that was read.
      if (a && shown.current === from) onGo(a.id);
    },
    [onGo, source],
  );

  const act = (what: PhotoAct) => opened && actions.act(what, [opened]);
  const offered = opened ? actsFor(view, [opened], actions.who, actions.without) : { first: [], rest: [] };
  const swipe = React.useRef<{ x: number; y: number } | null>(null);
  const sealed = useSealed(opened ?? undefined);
  const bare = useBare(opened ?? undefined);
  const isVideo = opened?.playback != null || (opened?.encrypted !== undefined && opened.kind === "video");

  const setShown = (on: boolean) => {
    setInfo(on);
    try {
      localStorage.setItem(INFO, on ? "1" : "0");
    } catch {
      /* it is only remembered where it can be */
    }
  };

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            stage.current?.focus();
          }}
          // Focus goes to the photo's place in the list, which the list sees to.
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            const t = e.target as HTMLElement;
            if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || t.closest("input, textarea, video, [role=menu], [data-own-keys]") || (zoom && stage.current?.contains(t))) return;
            if (e.key === "ArrowLeft") void go(before);
            if (e.key === "ArrowRight") void go(after);
          }}
          className="dark fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none [color-scheme:dark]"
        >
          <header className="flex h-14 shrink-0 items-center gap-1 px-2 pt-safe sm:px-3">
            <Bar label="Back to the list" onClick={() => onClose()} icon={ArrowLeft} />
            <div className="min-w-0 flex-1 px-1">
              <DialogPrimitive.Title className="truncate text-sm font-medium" aria-live="polite">
                {opened ? (
                  <>
                    <span className="sr-only">{photoName(opened)}</span>
                    <span aria-hidden>{takenText(opened, detail.data?.details)}</span>
                  </>
                ) : (
                  "Photo"
                )}
              </DialogPrimitive.Title>
              {bare && <p className="truncate text-xs text-warning-text">Not encrypted, though its library is</p>}
              {(sealed?.name || opened?.originalName) && <p className="hidden truncate text-xs text-muted-foreground sm:block">{sealed?.name ?? opened?.originalName}</p>}
            </div>
            {opened && !isVideo && opened.motion && <Bar label={moving ? "Stop" : "Play the live photo"} onClick={() => setMoving(!moving)} icon={moving ? Square : Play} />}
            {opened && !isVideo && opened.thumbnail === "ready" && <Bar className="hidden sm:inline-flex" label={zoom ? "Fit to the window" : "Zoom in"} onClick={() => setZoom(!zoom)} icon={zoom ? ZoomOut : ZoomIn} />}
            {offered.first.map((a) => (
              <Bar key={a} className={a === "favourite" || a === "unfavourite" || a === "restore" ? "" : "hidden sm:inline-flex"} label={ACT_LABEL[a]} onClick={() => act(a)} icon={ACT_ICON[a]} on={a === "unfavourite"} disabled={actions.busy !== null} />
            ))}
            {opened && <Bar label={info ? "Hide details" : "Show details"} onClick={() => setShown(!info)} icon={Info} on={info} pressed={info} />}
            {offered.first.length + offered.rest.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label="More">
                    <MoreVertical />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {[...offered.first.map((a) => ({ a, small: true })), ...offered.rest.map((a) => ({ a, small: false }))].map(({ a, small }) => {
                    const Icon = ACT_ICON[a];
                    return (
                      <DropdownMenuItem key={a} className={cn("min-h-11 gap-2 sm:min-h-9", small && "sm:hidden", (a === "trash" || a === "erase") && "text-destructive-text")} onSelect={() => act(a)}>
                        <Icon className="h-4 w-4" aria-hidden />
                        {ACT_LABEL[a]}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </header>

          <div className="relative flex min-h-0 flex-1">
            <div className="relative flex min-w-0 flex-1 flex-col">
              <div
                ref={stage}
                tabIndex={-1}
                className={cn("relative min-h-0 flex-1 outline-none", zoom ? "overflow-auto" : "touch-pan-y overflow-hidden")}
                onPointerDown={(e) => e.pointerType === "touch" && e.isPrimary && !zoom && (swipe.current = { x: e.clientX, y: e.clientY })}
                onPointerCancel={() => (swipe.current = null)}
                onPointerUp={(e) => {
                  const s = swipe.current;
                  swipe.current = null;
                  if (!s || Math.abs(e.clientX - s.x) < 56 || Math.abs(e.clientY - s.y) > 60) return;
                  void go(e.clientX > s.x ? before : after);
                }}
              >
                {opened ? (
                  <Stage key={opened.id} orgId={orgId} asset={opened} zoom={zoom} moving={moving} onEnded={() => setMoving(false)} />
                ) : detail.error ? (
                  <div className="mx-auto max-w-lg p-6">
                    <LoadError what="this photo" error={detail.error} onRetry={detail.reload} />
                  </div>
                ) : (
                  <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 motion-safe:animate-spin" aria-label="Loading" />
                )}
              </div>
              {before && !zoom && <Step side="left" onClick={() => void go(before)} />}
              {after && !zoom && <Step side="right" onClick={() => void go(after)} />}
              {stack.data && stack.data.assets.length > 1 && (
                <ul aria-label="In this stack" data-own-keys className="flex shrink-0 justify-center gap-1.5 overflow-x-auto p-2">
                  {stack.data.assets.map((a) => (
                    <li key={a.id}>
                      <button type="button" aria-label={photoName(a)} aria-current={a.id === assetId ? "true" : undefined} onClick={() => onGo(a.id)} className={cn("block h-14 w-14 overflow-hidden rounded border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", a.id === assetId ? "border-primary" : "border-transparent opacity-70 hover:opacity-100")}>
                        <PhotoImage orgId={orgId} assetId={a.id} version={pictureOf(a)} fileId={a.encrypted?.fileId} alt="" className="h-full w-full" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {info && opened && (
              <aside aria-label="Details" className="absolute inset-0 z-10 overflow-y-auto border-l bg-card p-5 pb-safe sm:static sm:w-80 sm:shrink-0 lg:w-96">
                <Button variant="outline" size="sm" className="mb-4 h-10 sm:hidden" onClick={() => setShown(false)}>
                  Back to the {kindOf(opened).toLowerCase()}
                </Button>
                {side?.(opened)}
                <PhotoDetails orgId={orgId} slug={slug} asset={opened} detail={detail} who={actions.who} onEdit={() => act("edit")} onTag={() => act("tag")} />
              </aside>
            )}
          </div>
          {/* The ones next to it, ready before they are asked for. */}
          <div hidden>
            {[before, after].map((p) => {
              const a = p && source.at(p);
              return a && a.playback === null && a.thumbnail === "ready" ? <PhotoImage key={a.id} orgId={orgId} assetId={a.id} version={pictureOf(a)} fileId={a.encrypted?.fileId} part="preview" alt="" /> : null;
            })}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Bar({ label, icon: Icon, onClick, className, on = false, pressed, disabled }: { label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void; className?: string; on?: boolean; pressed?: boolean; disabled?: boolean }) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} className={cn("h-11 w-11 sm:h-9 sm:w-9", className)} onClick={onClick}>
      <Icon className={cn(on && "text-primary")} />
    </Button>
  );
}

function Step({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={side === "left" ? "Photo before" : "Next photo"}
      onClick={onClick}
      className={cn("absolute top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-scrim text-scrim-foreground transition-colors hover:bg-scrim-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", side === "left" ? "left-2" : "right-2")}
    >
      <Icon className="h-6 w-6" aria-hidden />
    </button>
  );
}

const BROWSER_SHOWS = /^image\/(jpeg|png|webp|avif|gif)$/;

function Stage({ orgId, asset, zoom, moving, onEnded }: { orgId: string; asset: PhotoAsset; zoom: boolean; moving: boolean; onEnded: () => void }) {
  const vault = useVault();
  const sealed = useSealed(asset);
  if (asset.encrypted && !vault.byId(asset.encrypted.keyId)) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <UnlockNotice orgId={orgId} libraryId={asset.libraryId} />
      </div>
    );
  }
  if (asset.playback !== null || (asset.encrypted && asset.kind === "video")) return <Movie key={sealed?.mime ?? ""} orgId={orgId} asset={asset} part={asset.encrypted ? "original" : "playback"} type={safeType(sealed?.mime)} />;
  if (moving) return <Movie orgId={orgId} asset={asset} part="motion" onEnded={onEnded} />;
  if (asset.thumbnail !== "ready") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        {asset.thumbnail === "pending" ? "The picture is getting ready." : "There is no picture of this file to show. You can download it."}
      </div>
    );
  }
  return zoom ? <Large orgId={orgId} asset={asset} /> : <Fit orgId={orgId} asset={asset} />;
}

/** The small picture at once, and the good one over it when it is there. */
function Fit({ orgId, asset }: { orgId: string; asset: PhotoAsset }) {
  return (
    <>
      <PhotoImage orgId={orgId} assetId={asset.id} version={pictureOf(asset)} fileId={asset.encrypted?.fileId} alt="" fit="contain" className="absolute inset-0 h-full w-full bg-transparent" />
      <PhotoImage orgId={orgId} assetId={asset.id} version={pictureOf(asset)} fileId={asset.encrypted?.fileId} part="preview" alt={photoName(asset)} fit="contain" className="absolute inset-0 h-full w-full bg-transparent" />
    </>
  );
}

/** Large enough to look around in, from the file itself where the browser can show it. */
function Large({ orgId, asset }: { orgId: string; asset: PhotoAsset }) {
  const read = useReadFile(orgId);
  const mime = useSealed(asset)?.mime ?? asset.mime;
  const [url, setUrl] = React.useState<string | null>(null);
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = box.current?.parentElement;
    if (el) {
      el.scrollTo(el.scrollWidth / 2 - el.clientWidth / 2, el.scrollHeight / 2 - el.clientHeight / 2);
      el.focus();
    }
    if (!BROWSER_SHOWS.test(mime) || asset.sizeBytes > 40_000_000) return;
    const abort = new AbortController();
    let made: string | null = null;
    read(asset, "original", { signal: abort.signal, type: mime }).then(
      (b) => {
        if (!abort.signal.aborted) setUrl((made = URL.createObjectURL(b)));
      },
      () => undefined, // the preview stays
    );
    return () => {
      abort.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [read, asset.id, mime, asset.sizeBytes]);
  return (
    <div ref={box} className="relative h-[250%] w-[250%]">
      <PhotoImage orgId={orgId} assetId={asset.id} version={pictureOf(asset)} fileId={asset.encrypted?.fileId} part="preview" alt={photoName(asset)} fit="contain" className="absolute inset-0 h-full w-full bg-transparent" />
      {url && <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain" />}
    </div>
  );
}

const ASK_ABOVE = 60_000_000;

/** A video, read whole first: the browser cannot ask for a piece of it with the session's token. */
function Movie({ orgId, asset, part, type, onEnded }: { orgId: string; asset: PhotoAsset; part: "playback" | "motion" | "original"; /** Of one that is encrypted. */ type?: string; onEnded?: () => void }) {
  const read = useReadFile(orgId);
  const big = (part === "original" || (part === "playback" && asset.playback === "original")) && asset.sizeBytes > ASK_ABOVE;
  const [wanted, setWanted] = React.useState(!big);
  const [state, setState] = React.useState<{ url: string } | "loading" | "failed" | "unplayable">("loading");
  const [again, setAgain] = React.useState(0);
  React.useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    let made: string | null = null;
    setState("loading");
    read(asset, part, { signal: abort.signal, ...(type ? { type } : {}) }).then(
      (b) => !abort.signal.aborted && setState({ url: (made = URL.createObjectURL(b)) }),
      () => !abort.signal.aborted && setState("failed"),
    );
    return () => {
      abort.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [read, asset.id, part, type, wanted, again]);
  if (typeof state === "object") return <video src={state.url} controls autoPlay={part === "motion" || big} muted={part === "motion"} playsInline aria-label={photoName(asset)} onEnded={onEnded} onError={() => setState("unplayable")} className="absolute inset-0 h-full w-full bg-black object-contain" />;
  return (
    <>
      <PhotoImage orgId={orgId} assetId={asset.id} version={pictureOf(asset)} fileId={asset.encrypted?.fileId} part={asset.thumbnail === "ready" ? "preview" : "thumbnail"} alt="" fit="contain" className="absolute inset-0 h-full w-full bg-transparent opacity-50" />
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm" role="status">
        {!wanted ? (
          <Button onClick={() => setWanted(true)}>
            <Play aria-hidden /> Play ({formatBytes(asset.sizeBytes)})
          </Button>
        ) : state === "loading" ? (
          <span className="flex items-center gap-2 rounded-md bg-scrim px-3 py-2">
            <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden /> Loading the video
          </span>
        ) : (
          <span className="space-y-3 rounded-md bg-scrim px-4 py-3">
            <span className="block">{state === "failed" ? "The video could not be loaded." : "This browser cannot play this video. You can download it."}</span>
            {state === "failed" && (
              <Button variant="outline" size="sm" onClick={() => setAgain(again + 1)}>
                Try again
              </Button>
            )}
          </span>
        )}
      </div>
    </>
  );
}
