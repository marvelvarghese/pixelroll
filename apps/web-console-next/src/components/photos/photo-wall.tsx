"use client";

import * as React from "react";
import Link from "next/link";
import { LockOpen, Play } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { cn } from "@/lib/cn";
import { lengthOf, photoName } from "./describe";
import { PhotoImage, pictureOf } from "./photo-image";
import { copiesLabel, copiesTone } from "./photos";
import { useBare } from "./vault";

/** How many a wall takes: whole rows on a wide window, and on a phone. */
export const WALL = 18;
const WALL_NARROW = 10;
/** These take four places. */
const LARGE = new Set([0, 5]);

/** A few photos edge to edge, two of them large. Each opens where `hrefOf` says. */
export function PhotoWall({ orgId, photos, hrefOf, label }: { orgId: string; photos: PhotoAsset[]; hrefOf: (a: PhotoAsset) => string; label: string }) {
  return (
    <ul aria-label={label} className="-mx-4 grid grid-flow-row-dense grid-cols-4 gap-[var(--wall)] sm:mx-0 lg:grid-cols-8">
      {photos.slice(0, WALL).map((a, i) => (
        <li key={a.id} className={cn("aspect-square", LARGE.has(i) && photos.length > 4 && "col-span-2 row-span-2", i >= WALL_NARROW && "max-lg:hidden")}>
          <Tile orgId={orgId} asset={a} large={LARGE.has(i)} href={hrefOf(a)} />
        </li>
      ))}
    </ul>
  );
}

function Tile({ orgId, asset, large, href }: { orgId: string; asset: PhotoAsset; large: boolean; href: string }) {
  const bare = useBare(asset);
  const tone = copiesTone(asset.copies);
  return (
    <Link href={href} aria-label={`${photoName(asset)}${tone !== "ok" ? `, ${copiesLabel(asset.copies)}` : ""}${bare ? ", not encrypted" : ""}`} className="relative block h-full w-full overflow-hidden bg-muted outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
      <PhotoImage orgId={orgId} assetId={asset.id} part={large && !asset.playback ? "preview" : "thumbnail"} version={pictureOf(asset)} fileId={asset.encrypted?.fileId} alt="" className="h-full w-full" />
      <span aria-hidden className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex flex-wrap items-center gap-1">
        {tone !== "ok" && <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold", tone === "bad" ? "bg-destructive text-destructive-foreground" : "bg-on-photo text-destructive-on-photo")}>
            {asset.copies.verified} of {asset.copies.wanted}
            <span className={large ? undefined : "max-sm:hidden"}> {asset.copies.wanted === 1 ? "copy" : "copies"}</span>
          </span>}
        {bare && (
          <span className="rounded-full bg-on-photo p-1 text-ink-on-photo">
            <LockOpen className="h-3 w-3" />
          </span>
        )}
      </span>
      {asset.playback !== null && (
        <span aria-hidden className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-scrim px-2 py-0.5 text-xs font-medium tabular-nums text-scrim-foreground">
          <Play className="h-3 w-3 fill-current" />
          {lengthOf(asset.durationMs)}
        </span>
      )}
    </Link>
  );
}
