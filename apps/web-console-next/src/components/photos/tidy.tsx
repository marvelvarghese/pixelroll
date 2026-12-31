"use client";

import * as React from "react";
import { Check, Maximize2 } from "lucide-react";
import type { PhotoAsset, PhotoTrip } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { dayOf, photoName } from "./describe";
import { PhotoImage, pictureOf } from "./photo-image";
import { formatBytes } from "./photos";
import { usePhotosQuery } from "./storage-data";
import { plural } from "./storage";

// What the pages for cleaning up and for journeys share.

export const cleanupKey = ["library", "cleanup"] as const;
export const tripsKey = ["library", "trips"] as const;

export function useTrips(orgId: string) {
  const { client } = useSession();
  return usePhotosQuery(orgId, tripsKey, () => client.photoLibrary.trips(orgId), { staleTime: 10 * 60_000 });
}

/** "Munnar", or the countries it was in, or nothing where nobody knows. */
export function tripPlace(t: Pick<PhotoTrip, "town" | "countries">): string | null {
  if (t.town) return t.town;
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  return t.countries.map((c) => names.of(c) ?? c).join(" and ") || null;
}
export function tripTitle(t: PhotoTrip): string {
  const days = Math.round((Date.parse(t.lastDay) - Date.parse(t.firstDay)) / 86_400_000) + 1;
  const place = tripPlace(t);
  return place ? `${plural(days, "day")} in ${place}` : `${plural(days, "day")} away`;
}
/** What its album is called, until somebody writes something else. */
export const tripName = (t: PhotoTrip): string => `${tripPlace(t) ?? "Trip"}, ${new Date(t.firstDay).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}`;
export const tripDays = (t: PhotoTrip): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).formatRange(new Date(t.firstDay), new Date(t.lastDay));
export const tripHref = (slug: string, t: Pick<PhotoTrip, "firstDay" | "lastDay">): string => `/orgs/${slug}/photos/trips/${t.firstDay}_${t.lastDay}`;

/** One photo to tick or not. `picked` left out: it stays, and there is nothing to tick. */
export function Tick({ orgId, asset, picked, onTurn, onCloser }: { orgId: string; asset: PhotoAsset; picked?: boolean; onTurn?: () => void; onCloser: () => void }) {
  const picture = (
    <>
      <PhotoImage orgId={orgId} assetId={asset.id} version={pictureOf(asset)} alt="" className="aspect-square w-full" />
      {picked && <span aria-hidden className="absolute inset-0 bg-black/35" />}
      {picked !== undefined && (
        <span aria-hidden className={cn("absolute bottom-1.5 left-1.5 grid h-6 w-6 place-items-center rounded-full border-2", picked ? "border-primary bg-primary text-primary-foreground" : "border-white bg-black/55")}>
          {picked && <Check className="h-4 w-4" strokeWidth={3} />}
        </span>
      )}
      {picked === undefined && <span className="absolute bottom-1.5 left-1.5 rounded-full bg-background px-2 py-0.5 text-xs font-medium text-foreground">Stays</span>}
    </>
  );
  const shape = "relative block w-full overflow-hidden rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
  return (
    <li className="relative" data-tick={asset.id}>
      {picked === undefined ? (
        <div className={shape}>{picture}</div>
      ) : (
        <button type="button" role="checkbox" aria-checked={picked} aria-label={photoName(asset)} onClick={onTurn} className={shape}>
          {picture}
        </button>
      )}
      <button type="button" aria-label={`Look closer: ${photoName(asset)}`} onClick={onCloser} className="absolute right-0 top-0 grid h-11 w-11 place-items-center text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span className="grid h-7 w-7 place-items-center rounded-full bg-black/55">
          <Maximize2 className="h-3.5 w-3.5" aria-hidden />
        </span>
      </button>
    </li>
  );
}
export const TICKS = "grid grid-cols-3 gap-1.5 sm:grid-cols-5 lg:grid-cols-7";

/** The whole photo, to see whether it is worth keeping. */
export function Closer({ orgId, asset, onClose }: { orgId: string; asset: PhotoAsset; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(on) => !on && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="break-words pr-10">{asset.originalName ?? "Photo"}</DialogTitle>
          <DialogDescription>
            {dayOf(asset.takenAt)} · {formatBytes(asset.sizeBytes)}
          </DialogDescription>
        </DialogHeader>
        <PhotoImage orgId={orgId} assetId={asset.id} part="preview" version={pictureOf(asset)} fit="contain" alt={photoName(asset)} className="h-[65dvh] w-full rounded-lg" />
      </DialogContent>
    </Dialog>
  );
}

/** What is done with the ticked ones, always in reach. */
export function ActBar({ children }: { children: React.ReactNode }) {
  return <div className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-20 flex justify-center md:bottom-6">{children}</div>;
}
export const SmallAct = ({ children, className, ...props }: React.ComponentProps<typeof Button>) => (
  <Button variant="ghost" size="sm" className={cn("-mx-4", className)} {...props}>
    {children}
  </Button>
);
