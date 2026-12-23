"use client";

import * as React from "react";
import type { StorageConnectionDetail } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Field } from "./page-parts";
import { formatBytes } from "./photos";
import { plural } from "./storage";

/** Files of photos that were deleted for good, and how long they are kept on this service. */
export function ConnectionTrashCard({ connection: c, manage, busy, onDays, onEmpty }: { connection: StorageConnectionDetail; manage: boolean; busy: boolean; onDays: (days: number) => Promise<void>; onEmpty: () => Promise<void> }) {
  const [days, setDays] = React.useState(String(c.trash.days));
  const [asking, setAsking] = React.useState(false);
  const [shorter, setShorter] = React.useState(false);
  React.useEffect(() => setDays(String(c.trash.days)), [c.trash.days]);
  const n = Number(days);
  const wrong = days.trim() === "" || !Number.isInteger(n) || n < 0 || n > 90;
  const held = c.trash.files ? `${plural(c.trash.files, "file")}, ${formatBytes(c.trash.bytes)}` : "Empty";
  return (
    <Card>
      <CardHeader>
        <CardTitle>Deleted photos</CardTitle>
        <CardDescription>When a photo is deleted for good, its file waits here in the folder .photos/trash. Take it out with the service’s own app if you want it back.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <span>
            In the trash: <span className="font-medium">{held}</span>
          </span>
          {manage && c.trash.files > 0 && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setAsking(true)}>
              Empty the trash
            </Button>
          )}
        </div>
        {manage ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (wrong) return;
              if (n < c.trash.days && c.trash.files > 0) setShorter(true);
              else void onDays(n);
            }}
          >
            <Field id="trash-days" label="Days to keep them" hint="0 to 90. With 0 they are deleted at once. They take up space until then." error={wrong ? "Enter a whole number from 0 to 90." : undefined}>
              {(p) => <Input {...p} inputMode="numeric" autoComplete="off" className="max-w-28" value={days} onChange={(e) => setDays(e.target.value)} />}
            </Field>
            <Button type="submit" variant="outline" disabled={busy || wrong || n === c.trash.days}>
              Save
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">Kept for {plural(c.trash.days, "day")}.</p>
        )}
      </CardContent>
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Empty the trash?" description={`Everything in the trash of ${c.label} is deleted now (${held}), whoever deleted the photos. Nobody can bring them back after that.`} confirmLabel="Delete them" onConfirm={onEmpty} />
      <ConfirmDialog
        open={shorter}
        onOpenChange={setShorter}
        title={n === 0 ? "Delete them at once from now on?" : `Keep them for ${plural(n, "day")} only?`}
        description={`This goes for what is in the trash now too (${held}). ${n === 0 ? "All of it is deleted right away" : "What has been there longer is deleted right away"}, and nobody can bring it back.`}
        confirmLabel="Save and delete"
        onConfirm={() => onDays(n)}
      />
    </Card>
  );
}
