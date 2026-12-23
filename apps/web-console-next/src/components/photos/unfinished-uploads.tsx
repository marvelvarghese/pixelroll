"use client";

import * as React from "react";
import type { PhotoUpload } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { plainUnsaid, sayPlain } from "./encryption";
import { formatBytes, photosErrorMessage, UPLOAD_TYPES } from "./photos";
import { plural } from "./storage";
import { usePhotosQuery, useTenant } from "./storage-data";
import { PlainDialog, useUploadsHere } from "./uploads";

/**
 * Large files that were cut off, by a closed tab or a lost line. A page may not
 * open a file again by itself, so the person chooses it, and it goes on from
 * where it was.
 */
export function UnfinishedUploads({ orgId }: { orgId: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const { going, busy, add } = useUploadsHere();
  const all = usePhotosQuery(orgId, ["library", "unfinished"], () => client.photoUploads.list(orgId), { staleTime: 0, poll: (u) => (u?.length ? 15_000 : false) });
  const reload = React.useRef(all.reload);
  reload.current = all.reload;
  // One that was going in this tab is over, or was given up.
  const before = React.useRef(busy);
  React.useEffect(() => {
    if (before.current && !busy) reload.current();
    before.current = busy;
  }, [busy]);
  const input = React.useRef<HTMLInputElement>(null);
  const [wanted, setWanted] = React.useState<PhotoUpload | null>(null);
  const [asking, setAsking] = React.useState<PhotoUpload | null>(null);
  const libraries = useTenant(orgId).data?.libraries;
  const [plain, setPlain] = React.useState<{ file: File; target: { orgId: string; libraryId: string; libraryName: string } } | null>(null);
  const left = all.data?.filter((u) => !going.has(u.id)) ?? [];
  if (left.length === 0) return null;

  const take = (file: File | undefined) => {
    if (!file || !wanted) return;
    // Another file would start from nothing, and leave this one where it is.
    if (file.size !== wanted.sizeBytes) return toast({ kind: "warning", title: "That is another file", description: `Choose ${wanted.filename ?? "the same file"}, ${formatBytes(wanted.sizeBytes)}.` });
    const libraryName = libraries?.find((l) => l.id === wanted.libraryId)?.name ?? "A library you cannot see";
    const target = { orgId, libraryId: wanted.libraryId, libraryName };
    if (plainUnsaid(wanted.libraryId, libraryName)) return setPlain({ file, target });
    add([file], target);
  };
  return (
    <section aria-label="Unfinished uploads" className="rounded-lg border px-4 py-3 text-sm">
      <h2 className="font-medium">{plural(left.length, "upload")} not finished</h2>
      <p className="text-muted-foreground">Choose the same file again and it goes on from where it was. It may also be going on in another tab or device.</p>
      <ul className="mt-2 divide-y">
        {left.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
            <div className="min-w-0 flex-1 basis-48">
              <p className="[overflow-wrap:anywhere]">{u.filename ?? "A file"}</p>
              <p className="text-xs text-muted-foreground">{u.state === "checking" ? "All of it is there, and is being checked" : `${formatBytes(held(u))} of ${formatBytes(u.sizeBytes)} uploaded`}</p>
            </div>
            {u.state === "open" && (
              <div className="flex gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setWanted(u);
                    input.current?.click();
                  }}
                >
                  Choose the file<span className="sr-only"> {u.filename}</span>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setAsking(u)}>
                  Drop<span className="sr-only"> {u.filename}</span>
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <input
        ref={input}
        type="file"
        accept={UPLOAD_TYPES}
        className="hidden"
        aria-hidden
        tabIndex={-1}
        data-testid="resume-input"
        onChange={(e) => {
          take(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <PlainDialog
        name={plain?.target.libraryName ?? null}
        onClose={() => setPlain(null)}
        onYes={() => {
          if (!plain) return;
          sayPlain(plain.target.libraryId, plain.target.libraryName);
          add([plain.file], plain.target);
        }}
      />
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(on) => !on && setAsking(null)}
        title="Drop this upload?"
        description={`What was uploaded of ${asking?.filename ?? "it"} is deleted from your storage. The file on your device stays.`}
        cancelLabel="Keep it"
        confirmLabel="Drop upload"
        onConfirm={async () => {
          const r = await wrap(() => client.photoUploads.cancel(orgId, asking!.id));
          if (!r.ok) toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
          reload.current();
        }}
      />
    </section>
  );
}

/** Bytes that arrived, in parts that may have come in any order. */
export function held(u: PhotoUpload): number {
  if (!u.parts) return u.receivedBytes;
  return u.parts.reduce((n, p) => n + Math.min(u.sizeBytes, p * u.partBytes) - (p - 1) * u.partBytes, 0);
}
