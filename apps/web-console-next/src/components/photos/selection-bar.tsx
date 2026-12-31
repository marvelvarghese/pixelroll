"use client";

import * as React from "react";
import { Loader2, MoreVertical, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { ACT_ICON } from "./act-icons";
import type { Selection } from "./photo-grid";
import { ACT_LABEL, actsFor, type PhotoView } from "./photo-rules";
import { plural } from "./storage";
import type { PhotoActions } from "./use-photo-actions";

/** What can be done with the photos that are chosen. */
export function SelectionBar({ selection, view, actions }: { selection: Selection; view: PhotoView; actions: PhotoActions }) {
  if (!selection.on) return null;
  const chosen = [...selection.chosen.values()];
  const { first, rest } = actsFor(view, chosen, actions.who, actions.without);
  return (
    <div role="region" aria-label="Chosen photos" className="fixed inset-x-2 bottom-[calc(env(safe-area-inset-bottom)+4.75rem)] z-30 flex justify-center md:bottom-6 md:left-28">
      <div className="flex max-w-full items-center gap-0.5 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl">
        <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label="Stop choosing" onClick={selection.clear}>
          <X />
        </Button>
        <p role="status" className="mr-2 flex items-center gap-2 whitespace-nowrap text-sm font-medium tabular-nums">
          {actions.busy ? (
            <>
              <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden />
              {actions.busy}
            </>
          ) : chosen.length === 0 ? (
            "Choose photos"
          ) : (
            <>
              <span className="sm:hidden" aria-hidden>
                {chosen.length}
              </span>
              <span className="sr-only sm:not-sr-only">{plural(chosen.length, "photo")}</span>
            </>
          )}
        </p>
        {first.map((a) => {
          const Icon = ACT_ICON[a];
          const words = view === "trash" || a === "unarchive" || a === "unlock";
          return (
            <Button key={a} variant="ghost" size={words ? "default" : "icon"} className={cn("h-11 sm:h-9", words ? "px-3" : "w-11 sm:w-9", a === "erase" && "text-destructive-text")} aria-label={words ? undefined : ACT_LABEL[a]} title={ACT_LABEL[a]} disabled={actions.busy !== null} onClick={() => actions.act(a, chosen)}>
              <Icon />
              {words && ACT_LABEL[a]}
            </Button>
          );
        })}
        {rest.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label="More" disabled={actions.busy !== null}>
                <MoreVertical />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
              {rest.map((a) => {
                const Icon = ACT_ICON[a];
                return (
                  <DropdownMenuItem key={a} className="min-h-11 gap-2 sm:min-h-9" onSelect={() => actions.act(a, chosen)}>
                    <Icon className="h-4 w-4" aria-hidden />
                    {ACT_LABEL[a]}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
