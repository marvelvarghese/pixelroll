"use client";

import * as React from "react";
import { Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";
import { LoadError } from "./page-parts";
import { fileName, indexSummary, pathSteps } from "./photos";
import { usePhotosQuery } from "./storage-data";

/** Chooses a folder on a connection by opening it. `value` ends in a slash; empty is all of it. */
export function FolderPicker({ orgId, connectionId, value, onChange }: { orgId: string; connectionId: string; value: string; onChange: (folder: string) => void }) {
  const { client } = useSession();
  const [cursors, setCursors] = React.useState<string[]>([]);
  React.useEffect(() => setCursors([]), [connectionId, value]);
  const here = usePhotosQuery(
    orgId,
    ["storage", "folders", connectionId, value, cursors],
    async () => {
      const pages = [];
      for (const cursor of [undefined, ...cursors]) pages.push(await client.photos.connectionFiles(orgId, connectionId, { prefix: value, ...(cursor ? { cursor } : {}) }));
      return pages;
    },
    { poll: (p) => (p && p[0]!.index.state !== "ready" ? 5000 : false) },
  );
  const pages = here.data;
  const entries = pages?.flatMap((p) => p.entries) ?? [];
  const folders = entries.filter((e) => e.kind === "folder");
  const files = entries.length - folders.length;
  const next = pages?.at(-1)?.cursor;
  return (
    <div className="space-y-2">
      <nav aria-label="Folder" className="flex flex-wrap items-center gap-1 text-sm">
        {pathSteps(value).map((s, i, all) => (
          <React.Fragment key={s.prefix}>
            {i > 0 && <span className="text-muted-foreground">/</span>}
            {i === all.length - 1 ? (
              <span aria-current="location" className="break-all font-medium">
                {s.label}
              </span>
            ) : (
              <button type="button" className="min-h-6 break-all rounded underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onChange(s.prefix)}>
                {s.label}
              </button>
            )}
          </React.Fragment>
        ))}
      </nav>
      {here.error && <LoadError what="this folder" error={here.error} onRetry={here.reload} stale={pages !== null} />}
      {!pages ? (
        here.loading && <Skeleton className="h-32" />
      ) : (
        <div className="overflow-hidden rounded-md border">
          <p className="border-b bg-muted/40 px-3 py-2 text-xs text-muted-foreground" aria-live="polite">
            {pages[0]!.index.state === "ready" ? (files ? `${files.toLocaleString("en-US")}${next ? " or more" : ""} files directly in here. Folders inside are included.` : "Folders inside are included.") : indexSummary(pages[0]!.index)}
          </p>
          {folders.length === 0 ? (
            <p className="px-3 py-4 text-sm text-muted-foreground">No folders in here.</p>
          ) : (
            <ul className="max-h-64 divide-y overflow-y-auto">
              {folders.map((f) => (
                <li key={f.name}>
                  <button type="button" className="flex min-h-10 w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => onChange(f.name)}>
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 break-all">{fileName(f.name)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {next && (
            <div className="border-t p-2">
              <Button variant="ghost" size="sm" onClick={() => setCursors([...cursors, next])}>
                Show more
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
