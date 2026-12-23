"use client";

import * as React from "react";
import Link from "next/link";
import type { StorageConnection, StorageHealth } from "@saas/contracts/photos";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { LoadError } from "./page-parts";
import { plural, safetyOf } from "./storage";

/** The number that leads every storage page: photos down to their last copy, as the API counts them. */
export function SafetyCard({ health, connections, error, onRetry, detailsHref }: { health: StorageHealth | null; connections: StorageConnection[] | null; error: { code: string; message: string } | null; onRetry: () => void; detailsHref?: string }) {
  if (!health) return error ? <LoadError what="how safe your photos are" error={error} onRetry={onRetry} /> : <Skeleton className="h-28 w-full rounded-xl" />;
  const s = safetyOf(health, connections);
  const waiting = health.repairs?.waiting ?? 0;
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-x-10 gap-y-4 p-6">
        <div className="flex min-w-0 flex-1 basis-80 items-center gap-5">
          <p className={cn("text-5xl font-semibold tabular-nums tracking-tight", s.lastCopy > 0 || s.lost > 0 ? "text-destructive-text" : s.tone === "warning" ? "text-foreground" : "text-success-text")} data-testid="last-copy">
            {s.unknown ? <span aria-label="Not known">?</span> : s.lastCopy.toLocaleString("en-US")}
          </p>
          <div className="min-w-0">
            <h2 className="font-semibold">{s.lastCopy === 1 ? "photo is down to its last copy" : "photos are down to their last copy"}</h2>
            <p className="text-sm text-muted-foreground">{s.text}</p>
          </div>
        </div>
        <dl className="flex gap-8 text-sm">
          <div className="flex flex-col-reverse">
            <dt className="text-muted-foreground">missing a copy</dt>
            <dd className="text-xl font-semibold tabular-nums" data-testid="missing">
              {s.unknown ? "?" : s.missing.toLocaleString("en-US")}
            </dd>
          </div>
          <div className="flex flex-col-reverse">
            <dt className="text-muted-foreground">with no good copy</dt>
            <dd className={cn("text-xl font-semibold tabular-nums", s.lost > 0 && "text-destructive-text")} data-testid="lost">
              {s.unknown ? "?" : s.lost.toLocaleString("en-US")}
            </dd>
          </div>
        </dl>
        {(waiting > 0 || detailsHref || error) && (
          <p className="basis-full text-sm" aria-live="polite">
            {error ? "Could not refresh; this is how it was a moment ago. " : waiting > 0 ? `PixelRoll is working on ${plural(waiting, "photo")}. ` : ""}
            {detailsHref && (
              <Link className="rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={detailsHref}>
                See the details
              </Link>
            )}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
