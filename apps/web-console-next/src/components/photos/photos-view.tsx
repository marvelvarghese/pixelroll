"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { CheckSquare, SlidersHorizontal, ZoomIn, ZoomOut } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { LoadError } from "./page-parts";
import { PhotoGrid, useSelection, useSource, type GridHandle } from "./photo-grid";
import type { PhotoAct, PhotoView, Who } from "./photo-rules";
import { SIZES } from "./grid-layout";
import { JoinedSource, type PhotoSource } from "./photo-source";
import { PhotoViewer } from "./photo-viewer";
import { hasDrawer } from "./send";
import { SendDialog } from "./send-dialog";
import { fits } from "./photo-rules";
import { SelectionBar } from "./selection-bar";
import { plural } from "./storage";
import { useTenant } from "./storage-data";
import { setWall, useWall } from "./wall";
import { usePhotoActions, type PhotoActions } from "./use-photo-actions";

/** Who is looking, and which libraries they are in. */
export function useWho(orgId: string): Who {
  const { client } = useSession();
  const tenant = useTenant(orgId);
  const me = useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user));
  return React.useMemo(() => ({ userId: me.data?.id ?? "", libraries: tenant.data?.libraries ?? [] }), [me.data?.id, tenant.data]);
}

/** The photo in the page's address, so that a link goes to it and Back closes it. */
export function useOpenPhoto() {
  const id = useSearchParams().get("photo");
  const pushed = React.useRef(false);
  // Closed by the browser's own Back: there is nothing of ours to go back over.
  React.useEffect(() => {
    if (!id) pushed.current = false;
  }, [id]);
  const here = React.useRef(false);
  React.useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const to = (assetId: string | null) => {
    const url = new URL(window.location.href);
    if (assetId) url.searchParams.set("photo", assetId);
    else url.searchParams.delete("photo");
    return `${url.pathname}${url.search}`;
  };
  return {
    id,
    /** The one open now, for an answer that comes later; null once the page is left. */
    now: React.useCallback(() => (here.current ? new URL(window.location.href).searchParams.get("photo") : null), []),
    open: (assetId: string) => {
      pushed.current = true;
      window.history.pushState(null, "", to(assetId));
    },
    go: (assetId: string) => window.history.replaceState(null, "", to(assetId)),
    close: () => {
      if (pushed.current) window.history.back();
      else window.history.replaceState(null, "", to(null));
      pushed.current = false;
    },
  };
}

/**
 * A list of photos with everything around it: choosing, what can be done with
 * those chosen, and one photo large. The page says what the list is of.
 */
export function PhotosView({ orgId, slug, source: months, view, label, empty, toolbar, onSection, gridRef, act, ready = true, side, mayTakeOut = false, mayCover = false }: {
  orgId: string;
  slug: string;
  source: PhotoSource;
  view: PhotoView;
  label: string;
  empty: React.ReactNode;
  /** Between the bar's two ends. */
  toolbar?: React.ReactNode;
  onSection?: (section: number) => void;
  gridRef?: React.RefObject<GridHandle | null>;
  /** Does what only this page can, as adding to an album. True: it was dealt with. */
  act?: (what: PhotoAct, photos: PhotoAsset[], done: () => void) => boolean;
  /** False: something above the list is still to come. */
  ready?: boolean;
  side?: (asset: PhotoAsset) => React.ReactNode;
  /** In an album: this person may take photos out, or choose its cover. */
  mayTakeOut?: boolean;
  mayCover?: boolean;
}) {
  useSource(months);
  // One wall, or each month under its name.
  const { names } = useWall();
  const byMonth = months.sections().some((s) => s.label !== null);
  const source = React.useMemo(() => (byMonth && !names ? new JoinedSource(months) : months), [byMonth, names, months]);
  const [size, setSize] = React.useState<number | null>(null);
  const who = useWho(orgId);
  const selection = useSelection();
  const own = React.useRef<GridHandle>(null);
  const grid = gridRef ?? own;
  const photo = useOpenPhoto();
  const clear = selection.clear;
  React.useEffect(() => clear(), [months, clear]);

  // Put away while it is open: on to the next one, or back to the list if it was the last.
  const next = React.useRef<string | null>(null);
  const base = usePhotoActions({
    orgId,
    source,
    who,
    onDone: (what, ids) => {
      if (what !== "download" && what !== "edit") clear();
      const open = photo.now();
      if (open && ids.includes(open) && !source.find(open)) {
        if (next.current) photo.go(next.current);
        else photo.close();
      }
    },
  });
  const [sending, setSending] = React.useState<PhotoAsset[] | null>(null);
  const [drawer, setDrawer] = React.useState(false);
  React.useEffect(() => setDrawer(hasDrawer()), []);
  const actions: PhotoActions = {
    ...base,
    without: [...(drawer ? [] : (["send"] as const)), ...(mayTakeOut ? [] : (["leaveAlbum"] as const)), ...(mayCover ? [] : (["cover"] as const))],
    act: (what, photos) => {
      const at = photo.id ? source.find(photo.id) : null;
      const beside = at && (source.at({ ...at, index: at.index + 1 }) ?? source.at({ ...at, index: at.index - 1 }) ?? source.at({ section: at.section + 1, index: 0 }));
      next.current = beside ? beside.id : null;
      if (what === "send") return setSending(photos.filter((a) => fits("send", a, who)));
      if (!act?.(what, photos, clear)) base.act(what, photos);
    },
  };

  const sections = source.sections();
  const status = source.status();
  const total = sections.reduce((n, s) => n + s.count, 0);
  // While one goes from photo to photo the list goes along, so that the photo's square is there to go back into.
  const over = React.useRef(photo.id);
  React.useEffect(() => {
    const was = over.current;
    over.current = photo.id;
    const place = was && photo.id && was !== photo.id ? source.find(photo.id) : null;
    if (place) grid.current?.show(place, false);
  }, [photo.id, source, grid]);
  // However it was closed, by the button or by Back, the focus goes to the photo that was open.
  const last = React.useRef(photo.id);
  React.useEffect(() => {
    const was = last.current;
    last.current = photo.id;
    const place = was && !photo.id ? source.find(was) : null;
    if (place) requestAnimationFrame(() => grid.current?.show(place));
  }, [photo.id, source, grid]);

  return (
    <div className="space-y-2" {...(selection.on ? { "data-choosing": true } : {})}>
      {status === "error" ? (
        <LoadError what={label.toLowerCase()} error={asProblem(source.error())} onRetry={() => source.retry()} />
      ) : status === "loading" || !ready ? (
        <GridSkeleton />
      ) : total === 0 ? (
        empty
      ) : (
        <>
          <div className="sticky top-14 z-20 -mx-4 flex min-h-[3.25rem] items-center gap-2 border-b bg-background px-4 py-1.5 md:top-0 md:-ml-3 md:-mr-8 md:pl-3 md:pr-8">
            {toolbar}
            <div className="ml-auto" />
            <p className="whitespace-nowrap text-xs tabular-nums text-muted-foreground max-sm:sr-only">
              {plural(total, "photo")}
              {source.more() && " so far"}
            </p>
            <LookMenu size={size} onResize={(by) => grid.current?.resize(by)} {...(byMonth ? { names } : {})} />
            <Button variant={selection.on ? "secondary" : "outline"} size="sm" className="h-9 shrink-0" aria-pressed={selection.on} onClick={() => (selection.on ? clear() : selection.set(() => new Map(), true))}>
              <CheckSquare aria-hidden />
              <span className="max-[379px]:sr-only">Choose</span>
            </Button>
          </div>
          {source.error() != null && <LoadError stale what={label.toLowerCase()} error={asProblem(source.error())} onRetry={() => void source.reload()} />}
          <SelectionBar selection={selection} view={view} actions={actions} />
          {source instanceof JoinedSource && !source.more() && source.broken(0) && (
            <Button variant="outline" size="sm" className="h-9" onClick={() => source.retry()}>
              Could not load. Try again
            </Button>
          )}
          <PhotoGrid ref={grid} orgId={orgId} source={source} label={label} selection={selection} onSize={(_, now) => setSize(now)} onOpen={(a) => photo.open(a.id)} {...(onSection ? { onSection } : {})} />
          {source.more() && (
            <div className="flex justify-center py-6">
              {source.broken(0) ? (
                <Button variant="outline" onClick={() => source.retry()}>
                  Could not load more. Try again
                </Button>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  Loading more
                </p>
              )}
            </div>
          )}
        </>
      )}
      {photo.id && <PhotoViewer orgId={orgId} slug={slug} source={source} view={view} assetId={photo.id} onGo={photo.go} onClose={photo.close} actions={actions} {...(side ? { side } : {})} />}
      {base.dialogs}
      {sending && sending.length > 0 && (
        <SendDialog
          orgId={orgId}
          photos={sending}
          onClose={() => setSending(null)}
          onSent={() => {
            setSending(null);
            clear();
          }}
          onLink={
            act && sending.some((a) => fits("share", a, who))
              ? () => {
                  setSending(null);
                  actions.act("share", sending);
                }
              : null
          }
          onDownload={() => {
            setSending(null);
            actions.act("download", sending);
          }}
        />
      )}
    </div>
  );
}

/** How the photos are laid out: larger, smaller, and with the names of months or without. */
function LookMenu({ size, onResize, names }: { size: number | null; onResize: (by: 1 | -1) => void; names?: boolean }) {
  // The menu stays while photos are made larger step by step.
  const keep = (by: 1 | -1) => (e: Event) => {
    e.preventDefault();
    onResize(by);
  };
  return (
    <>
      <div className="hidden shrink-0 lg:flex">
        <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Smaller photos" disabled={size === null || size >= SIZES - 1} onClick={() => onResize(1)}>
          <ZoomOut aria-hidden />
        </Button>
        <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Larger photos" disabled={size === null || size <= 0} onClick={() => onResize(-1)}>
          <ZoomIn aria-hidden />
        </Button>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label="View">
            <SlidersHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem disabled={size === null || size <= 0} onSelect={keep(-1)}>
            <ZoomIn className="h-4 w-4" aria-hidden />
            Larger photos
          </DropdownMenuItem>
          <DropdownMenuItem disabled={size === null || size >= SIZES - 1} onSelect={keep(1)}>
            <ZoomOut className="h-4 w-4" aria-hidden />
            Smaller photos
          </DropdownMenuItem>
          {names !== undefined && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem checked={names} onCheckedChange={(on) => setWall({ names: on === true })}>
                Names of months
              </DropdownMenuCheckboxItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

const asProblem = (e: unknown): { code: string; message: string } => ({ code: (e as { code?: string } | null)?.code ?? "network_error", message: "" });

export function GridSkeleton() {
  return (
    <div role="status" aria-label="Loading photos" className="grid grid-cols-3 gap-1 pt-16 max-sm:-mx-4 sm:grid-cols-5 lg:grid-cols-7">
      {Array.from({ length: 21 }, (_, i) => (
        <Skeleton key={i} className="aspect-square w-full rounded-none" />
      ))}
    </div>
  );
}
