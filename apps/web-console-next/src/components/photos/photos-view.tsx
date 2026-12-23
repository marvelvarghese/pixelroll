"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { CheckSquare } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { LoadError } from "./page-parts";
import { PhotoGrid, useSelection, useSource, type GridHandle } from "./photo-grid";
import type { PhotoAct, PhotoView, Who } from "./photo-rules";
import type { PhotoSource } from "./photo-source";
import { PhotoViewer } from "./photo-viewer";
import { SelectionBar } from "./selection-bar";
import { plural } from "./storage";
import { useTenant } from "./storage-data";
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
export function PhotosView({ orgId, slug, source, view, label, empty, toolbar, onSection, gridRef, act, ready = true, side, mayTakeOut = false, mayCover = false }: {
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
  useSource(source);
  const who = useWho(orgId);
  const selection = useSelection();
  const own = React.useRef<GridHandle>(null);
  const grid = gridRef ?? own;
  const photo = useOpenPhoto();
  const clear = selection.clear;
  React.useEffect(() => clear(), [source, clear]);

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
  const actions: PhotoActions = {
    ...base,
    without: [...(mayTakeOut ? [] : (["leaveAlbum"] as const)), ...(mayCover ? [] : (["cover"] as const))],
    act: (what, photos) => {
      const at = photo.id ? source.find(photo.id) : null;
      const beside = at && (source.at({ ...at, index: at.index + 1 }) ?? source.at({ ...at, index: at.index - 1 }) ?? source.at({ section: at.section + 1, index: 0 }));
      next.current = beside ? beside.id : null;
      if (!act?.(what, photos, clear)) base.act(what, photos);
    },
  };

  const sections = source.sections();
  const status = source.status();
  const total = sections.reduce((n, s) => n + s.count, 0);
  // However it was closed, by the button or by Back, the focus goes to the photo that was open.
  const last = React.useRef(photo.id);
  React.useEffect(() => {
    const was = last.current;
    last.current = photo.id;
    const place = was && !photo.id ? source.find(was) : null;
    if (place) requestAnimationFrame(() => grid.current?.show(place));
  }, [photo.id, source, grid]);

  return (
    <div className="space-y-2">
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
            <p className="ml-auto whitespace-nowrap text-xs tabular-nums text-muted-foreground">
              {plural(total, "photo")}
              {source.more() && " so far"}
            </p>
            <Button variant={selection.on ? "secondary" : "outline"} size="sm" className="h-9 shrink-0" aria-pressed={selection.on} onClick={() => (selection.on ? clear() : selection.set(() => new Map(), true))}>
              <CheckSquare aria-hidden />
              <span className="max-[379px]:sr-only">Choose</span>
            </Button>
          </div>
          {source.error() != null && <LoadError stale what={label.toLowerCase()} error={asProblem(source.error())} onRetry={() => void source.reload()} />}
          <SelectionBar selection={selection} view={view} actions={actions} />
          <PhotoGrid ref={grid} orgId={orgId} source={source} label={label} selection={selection} onOpen={(a) => photo.open(a.id)} {...(onSection ? { onSection } : {})} />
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
    </div>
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
