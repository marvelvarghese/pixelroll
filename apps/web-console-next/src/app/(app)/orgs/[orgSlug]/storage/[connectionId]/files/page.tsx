"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { File, Folder, FolderOpen } from "lucide-react";
import type { ConnectionFiles, StorageConnection } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/photos/page-parts";
import { canManage } from "@/components/photos/problems";
import { TransferBar } from "@/components/photos/transfer-bar";
import { fileName, formatBytes, indexSummary, pathSteps, photosErrorMessage } from "@/components/photos/photos";
import { plural } from "@/components/photos/storage";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function FilesPage() {
  const params = useParams<{ orgSlug: string; connectionId: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} id={params?.connectionId ?? ""} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, id, manage }: { orgId: string; slug: string; id: string; manage: boolean }) {
  const { client } = useSession();
  const router = useRouter();
  const [prefix, setPrefix] = React.useState("");
  const [page, setPage] = React.useState<ConnectionFiles | null>(null);
  const [connections, setConnections] = React.useState<StorageConnection[]>([]);
  const source = connections.find((c) => c.id === id);
  // By ref, in one folder: opening another starts over.
  const [chosen, setChosen] = React.useState<Set<string>>(new Set());
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // The folder asked for last: an answer for another one comes too late.
  const wanted = React.useRef(prefix);
  const shown = React.useRef(prefix);

  const open = React.useCallback(
    async (folder: string, cursor?: string) => {
      wanted.current = folder;
      setPrefix(folder);
      setChosen((old) => (cursor || old.size === 0 || shown.current === folder ? old : new Set()));
      shown.current = folder;
      const r = await wrap(() => client.photos.connectionFiles(orgId, id, { prefix: folder, ...(cursor ? { cursor } : {}) }));
      if (wanted.current !== folder) return;
      if (!r.ok) return setError(photosErrorMessage(r.error.code, r.error.message));
      setError(null);
      setPage((old) => (cursor && old?.prefix === folder ? { ...r.data, entries: [...old.entries, ...r.data.entries] } : r.data));
    },
    [client, orgId, id],
  );

  React.useEffect(() => {
    if (!manage) return;
    void open("");
    void wrap(() => client.photos.connections(orgId)).then((r) => r.ok && setConnections(r.data));
  }, [client, id, manage, open, orgId]);

  const paged = page !== null && page.entries.length > 100;
  const listing = page !== null && page.index.state !== "ready";
  React.useEffect(() => {
    // Someone who has asked for more is reading; do not take them back to the top.
    if (!listing || paged) return;
    const timer = setInterval(() => void open(wanted.current), 5000);
    return () => clearInterval(timer);
  }, [listing, paged, open]);

  const choose = (ref: string, on: boolean) =>
    setChosen((old) => {
      const next = new Set(old);
      if (on) next.add(ref);
      else next.delete(ref);
      return next;
    });

  const start = async (kind: "copy" | "move", to: StorageConnection) => {
    setBusy(true);
    const refs = [...chosen];
    // The API takes 100 files at a time.
    for (let i = 0; i < refs.length; i += 100) {
      const some = refs.slice(i, i + 100);
      const r = await wrap(() => client.photos.createTransfers(orgId, { kind, fromConnectionId: id, toConnectionId: to.id, files: some.map((ref) => ({ ref })) }));
      if (!r.ok) {
        setBusy(false);
        // What was taken before this stays taken; what is left stays ticked.
        setChosen(new Set(refs.slice(i)));
        return setError(`${i ? `${plural(i, "file")} of ${refs.length} ${i === 1 ? "is" : "are"} on the way, then it stopped. ` : ""}${photosErrorMessage(r.error.code, r.error.message)}`);
      }
    }
    router.push(`/orgs/${slug}/storage/transfers`);
  };

  const refresh = async () => {
    setBusy(true);
    const r = await wrap(() => client.photos.refreshFiles(orgId, id));
    setBusy(false);
    if (!r.ok) return setError(photosErrorMessage(r.error.code, r.error.message));
    await open(wanted.current);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold tracking-tight">{source?.label ?? "Files"}</h1>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {page ? indexSummary(page.index) : manage && !error ? "Reading the list" : ""}
          </p>
        </div>
        <Button variant="outline" disabled={busy || listing || !manage} onClick={() => void refresh()}>
          Look for changes
        </Button>
      </div>

      {!manage && <Notice tone="warning">Browsing shows the name of every file there, so only owners and admins of this workspace can do it.</Notice>}
      {error && (
        <Notice
          tone="error"
          action={
            <Button variant="outline" size="sm" onClick={() => void open(wanted.current)}>
              Try again
            </Button>
          }
        >
          {error}
        </Notice>
      )}

      <nav aria-label="Folder" className="flex flex-wrap items-center gap-1 text-sm">
        {pathSteps(prefix).map((s, i, all) => (
          <React.Fragment key={s.prefix}>
            {i > 0 && <span className="text-muted-foreground">/</span>}
            {i === all.length - 1 ? (
              <span aria-current="location" className="break-all font-medium">
                {s.label}
              </span>
            ) : (
              <button type="button" className="break-all rounded underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => void open(s.prefix)}>
                {s.label}
              </button>
            )}
          </React.Fragment>
        ))}
      </nav>

      {source && chosen.size > 0 && <TransferBar source={source} connections={connections} count={chosen.size} busy={busy} onStart={start} onClear={() => setChosen(new Set())} />}

      <Card>
        <CardContent className="p-0">
          {page === null || page.prefix !== prefix ? (
            <div className="p-4">{!error && manage ? <Skeleton className="h-40" /> : <p className="text-sm text-muted-foreground">Nothing to show.</p>}</div>
          ) : page.entries.length === 0 ? (
            <EmptyState icon={FolderOpen} title={listing ? "Still looking" : "Nothing here"} description={listing ? "Files show up here as PixelRoll finds them." : "This folder has no files PixelRoll can see."} />
          ) : (
            <ul className="divide-y">
              {page.entries.map((e) =>
                e.kind === "folder" ? (
                  <li key={`d:${e.name}`}>
                    <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => void open(e.name)}>
                      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 break-all font-medium">{fileName(e.name)}</span>
                    </button>
                  </li>
                ) : (
                  <li key={`f:${e.ref}`} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <Checkbox aria-label={`Choose ${fileName(e.name)}`} checked={chosen.has(e.ref)} onCheckedChange={(on) => choose(e.ref, on === true)} />
                    <File className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 break-all">{fileName(e.name)}</span>
                    <span className="hidden shrink-0 text-muted-foreground sm:inline">{e.modifiedAt ? new Date(e.modifiedAt).toLocaleDateString() : ""}</span>
                    <span className="w-16 shrink-0 text-right text-muted-foreground">{formatBytes(e.sizeBytes)}</span>
                  </li>
                ),
              )}
            </ul>
          )}
        </CardContent>
      </Card>
      {page?.cursor && page.prefix === prefix && (
        <Button variant="outline" onClick={() => void open(prefix, page.cursor!)}>
          Show more
        </Button>
      )}
    </div>
  );
}
