"use client";

import * as React from "react";
import type { TimelineBucket } from "@saas/contracts/photos";
import { cn } from "@/lib/cn";
import { LoadError } from "./page-parts";
import { PhotoImage } from "./photo-image";
import { bucketLabel } from "./photos";
import { yearsOf, type Time } from "./looks";
import { GridSkeleton } from "./photos-view";
import { plural } from "./storage";

const MONTH = (id: string) => bucketLabel(id).split(" ")[0]!;

/** Years, or the months of all years: a picture and a count for each. A press leads closer. */
export function TimesView({ orgId, reach, at, months, loading, error, onRetry, newestLast, hrefOf, onCloser, toolbar, empty }: {
  orgId: string;
  reach: "years" | "months";
  at: string | null;
  months: TimelineBucket[] | null;
  loading: boolean;
  error: Parameters<typeof LoadError>[0]["error"] | null;
  onRetry: () => void;
  newestLast: boolean;
  hrefOf: (id: string) => string;
  onCloser: (id: string) => void;
  toolbar: React.ReactNode;
  empty: React.ReactNode;
}) {
  const sorted = React.useMemo(() => (newestLast ? [...(months ?? [])].reverse() : (months ?? [])), [months, newestLast]);
  const years = React.useMemo(() => yearsOf(sorted, newestLast), [sorted, newestLast]);
  const box = React.useRef<HTMLDivElement>(null);
  const there = sorted.length > 0;
  // To the year one came from, or to the newest.
  React.useLayoutEffect(() => {
    if (!there) return;
    const to = at && box.current?.querySelector(`[data-time^="${at.slice(0, 4)}"]`);
    if (to) window.scrollTo({ top: to.getBoundingClientRect().top + window.scrollY - 116 });
    else window.scrollTo({ top: newestLast ? document.documentElement.scrollHeight : 0 });
  }, [there, at, reach, newestLast]);

  if (error && !months) return <LoadError what="your photos" error={error} onRetry={onRetry} />;
  if (loading && !months) return <GridSkeleton />;
  if (!there) return empty;
  const card = (t: Time, large: boolean) => (
    <a
      key={t.id}
      data-time={t.id}
      href={hrefOf(t.id)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        onCloser(t.id);
      }}
      className={cn("relative block overflow-hidden bg-muted outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background", large ? "aspect-[16/10] rounded-2xl" : "aspect-square rounded-xl")}
    >
      {t.cover && <PhotoImage orgId={orgId} assetId={t.cover} part={large ? "preview" : "thumbnail"} alt="" className="h-full w-full" />}
      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-scrim-solid/90 via-scrim-solid/60 to-transparent p-3 pt-10 text-scrim-foreground">
        <span className={cn("block font-semibold", large ? "text-2xl" : "text-base")}>{large ? t.id : MONTH(t.id)}</span>
        <span className="block text-xs">{plural(t.count, "photo")}</span>
      </span>
    </a>
  );
  return (
    <div className="space-y-2">
      <div className="sticky top-14 z-20 -mx-4 flex min-h-[3.25rem] items-center gap-2 border-b bg-background px-4 py-1.5 md:top-0 md:-ml-3 md:-mr-8 md:pl-3 md:pr-8">{toolbar}</div>
      <div ref={box} data-wall className="pt-2 [touch-action:pan-y]">
        {reach === "years" ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{years.map((y) => card(y, true))}</div>
        ) : (
          <div className="space-y-6">
            {years.map((y) => (
              <section key={y.id} data-time={y.id} aria-label={y.id}>
                <h2 className="mb-2 text-xl font-semibold tracking-tight">{y.id}</h2>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-6">{sorted.filter((m) => m.bucket.startsWith(y.id)).map((m) => card({ id: m.bucket, count: m.count, cover: m.coverAssetId ?? null }, false))}</div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
