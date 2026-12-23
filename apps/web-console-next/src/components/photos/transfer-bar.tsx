"use client";

import * as React from "react";
import type { StorageConnection } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { destinations } from "./photos";

/** What to do with the files that are ticked: copy or move them to another connection. */
export function TransferBar({ source, connections, count, busy, onStart, onClear }: { source: StorageConnection; connections: StorageConnection[]; count: number; busy: boolean; onStart: (kind: "copy" | "move", to: StorageConnection) => Promise<void>; onClear: () => void }) {
  const options = destinations(source, connections);
  const [chosen, setChosen] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  const to = options.find((c) => c.id === chosen) ?? options[0];
  const files = `${count} ${count === 1 ? "file" : "files"}`;

  return (
    <div role="region" aria-label="Chosen files" className="flex flex-wrap items-end gap-3 rounded-md border bg-muted/40 px-4 py-3">
      <p className="basis-full text-sm font-medium" aria-live="polite">
        {files} chosen
      </p>
      {to ? (
        <>
          <div className="min-w-48 space-y-1">
            <Label htmlFor="transfer-to">To</Label>
            <Select value={to.id} onValueChange={setChosen}>
              <SelectTrigger id="transfer-to">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button disabled={busy} onClick={() => void onStart("copy", to)}>
            Copy
          </Button>
          {source.mode === "rw" && (
            <Button variant="outline" disabled={busy} onClick={() => setAsking(true)}>
              Move
            </Button>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">There is no other connection that takes new files.</p>
      )}
      <Button variant="ghost" onClick={onClear}>
        Clear
      </Button>
      {to && (
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={`Move ${files}?`}
          description={`Each file is removed from ${source.label} once its copy on ${to.label} has been checked.`}
          confirmLabel="Move"
          onConfirm={() => onStart("move", to)}
        />
      )}
    </div>
  );
}
