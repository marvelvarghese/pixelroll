"use client";

import * as React from "react";
import type { LockedFiles } from "@saas/contracts/photos";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dayHere } from "./describe";
import { erasedText, plural } from "./storage";
import { useTrashDays } from "./storage-data";

/** Asks before photos are deleted for good, and what is to become of their files. */
export function EraseDialog({ orgId, open, onOpenChange, title, what, locked = null, confirmLabel, onErase }: { orgId: string; open: boolean; onOpenChange: (open: boolean) => void; title: string; /** What PixelRoll forgets. */ what: string; /** Copies nobody can delete yet, and until when. */ locked?: LockedFiles | null; confirmLabel: string; onErase: (deleteFilesNow: boolean) => void | Promise<void> }) {
  const days = useTrashDays(orgId, open);
  const [now, setNow] = React.useState(false);
  React.useEffect(() => {
    if (open) setNow(false);
  }, [open]);
  const id = React.useId();
  return (
    <ConfirmDialog open={open} onOpenChange={onOpenChange} title={title} description={`${what} This cannot be undone here.${now ? "" : ` ${erasedText(days)}`}${locked ? ` ${lockedText(locked)}` : ""}`} confirmLabel={confirmLabel} onConfirm={() => onErase(now)}>
      {days !== 0 && (
        <div className="flex items-start gap-3 rounded-md border p-3 text-sm">
          <Checkbox id={id} className="mt-0.5" checked={now} onCheckedChange={setNow} aria-labelledby={`${id}-name`} aria-describedby={`${id}-help`} />
          <div className="space-y-1">
            <label id={`${id}-name`} htmlFor={id} className="font-medium">
              Delete the files from my storage now
            </label>
            <p id={`${id}-help`} className="text-muted-foreground">
              {now
                ? "PixelRoll deletes them as soon as each storage answers, and cannot bring them back. The service may still keep them for a while in a bin of its own, or as old versions. You empty those there."
                : "For photos that should not stay there. It has to be chosen now."}
            </p>
          </div>
        </div>
      )}
    </ConfirmDialog>
  );
}

/** Of several answers, what is locked in all. */
export function lockedIn(all: (LockedFiles | undefined)[]): LockedFiles | null {
  const some = all.filter((l) => l !== undefined && l.files > 0) as LockedFiles[];
  if (some.length === 0) return null;
  return { files: some.reduce((n, l) => n + l.files, 0), until: some.map((l) => l.until).sort().at(-1)! };
}
export const lockedText = (l: LockedFiles | null): string => (l ? `${plural(l.files, "file")} on your storage ${l.files === 1 ? "is" : "are"} locked against deletion, the last until ${dayHere(l.until)}. ${l.files === 1 ? "It goes" : "They go"} then.` : "");
