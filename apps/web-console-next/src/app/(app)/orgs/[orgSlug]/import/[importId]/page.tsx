"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { ImportItem, ImportItemState, PhotoImport } from "@saas/contracts/photos-imports";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { SkeletonTable } from "@/components/ui/skeleton";
import { IMPORT_PROBLEM, ITEM_STATE, importActs, importCounts, importName, importShare, importStatus, isGoing, itemFilters, itemReason, undoText } from "@/components/photos/imports";
import { Field, LoadError, Meter, Notice, PageHeader } from "@/components/photos/page-parts";
import { formatBytes, photosErrorMessage } from "@/components/photos/photos";
import { plural } from "@/components/photos/storage";
import { useConnections, usePhotosQuery, useStorageAction, useTenant } from "@/components/photos/storage-data";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";

export default function OneImportPage() {
  const params = useParams<{ orgSlug: string; importId: string }>();
  return <OrgScope slug={params?.orgSlug ?? ""}>{(org) => <Inner orgId={org.id} slug={params?.orgSlug ?? ""} id={params?.importId ?? ""} />}</OrgScope>;
}

function Inner({ orgId, slug, id }: { orgId: string; slug: string; id: string }) {
  const { client } = useSession();
  const tenant = useTenant(orgId);
  const connections = useConnections(orgId);
  const q = usePhotosQuery(orgId, ["imports", id], () => client.photoImports.get(orgId, id), { poll: (i) => (i && isGoing(i) ? 3000 : false) });
  const { busy, problem, run } = useStorageAction(orgId);
  const [undo, setUndo] = React.useState(false);
  const [apiKey, setApiKey] = React.useState("");
  const i = q.data;
  const label = (c: string) => connections.data?.find((x) => x.id === c)?.label ?? (connections.data ? "removed storage" : "…");

  if (!i) return q.error ? <LoadError what="this import" error={q.error} onRetry={q.reload} /> : <SkeletonTable rows={4} />;
  const status = importStatus(i);
  const acts = importActs(i);
  const share = importShare(i);
  const library = tenant.data?.libraries.find((l) => l.id === i.libraryId);
  /** It is waiting for a key, and no other way on helps. */
  const asksKey = acts.resume && i.kind === "immich" && (i.problem === "key_needed" || i.problem === "source_refused" || i.state === "done");
  const act = async (work: () => Promise<PhotoImport>) => {
    const r = await run(work);
    if (r.ok) setApiKey("");
    q.reload();
  };

  return (
    <div className="space-y-6">
      <PageHeader title={importName(i, label)} description={library ? `Into ${library.name}, started ${new Date(i.createdAt).toLocaleString()}.` : `Started ${new Date(i.createdAt).toLocaleString()}.`}>
        {acts.stop && (
          <Button variant="outline" disabled={busy} onClick={() => void act(() => client.photoImports.cancel(orgId, id))}>
            Stop
          </Button>
        )}
        {acts.resume && !asksKey && (
          <Button variant="outline" disabled={busy} onClick={() => void act(() => client.photoImports.resume(orgId, id))}>
            {i.state === "done" ? "Try failed ones again" : "Go on"}
          </Button>
        )}
        {acts.undo && (
          <Button variant="outline" disabled={busy} onClick={() => setUndo(true)}>
            Undo
          </Button>
        )}
      </PageHeader>
      {problem && <Notice tone="error">{problem.text}</Notice>}
      {q.error && <LoadError what="this import" error={q.error} onRetry={q.reload} stale />}

      <section aria-label="How it stands" className="space-y-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p aria-live="polite">{importCounts(i)}</p>
          <Badge variant={status.tone}>{status.label}</Badge>
        </div>
        {share !== null && <Meter share={share} tone="primary" label="Photos dealt with" />}
        {i.counts.otherFiles > 0 && <p className="text-xs text-muted-foreground">{plural(i.counts.otherFiles, "other file is no photo or video and is not listed", "other files are no photos or videos and are not listed")}.</p>}
      </section>

      {i.source.pickerUrl && (
        <Notice
          tone="warning"
          title="Choose your photos"
          action={
            <Button asChild>
              <a href={i.source.pickerUrl} target="_blank" rel="noreferrer">
                Open Google Photos
              </a>
            </Button>
          }
        >
          Google Photos opens in a new tab. When you are done there, this page goes on by itself.
        </Notice>
      )}
      {i.problem && (
        <Notice tone={i.state === "failed" ? "error" : "warning"} title={i.state === "failed" ? "It stopped" : "It waits"} live={false}>
          {IMPORT_PROBLEM[i.problem]} {i.state === "running" && "It goes on by itself when that is over."}
        </Notice>
      )}
      {asksKey && (
        <form
          className="flex max-w-xl flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => client.photoImports.resume(orgId, id, { apiKey }));
          }}
        >
          <div className="min-w-0 flex-1 basis-60">
            <Field id="resume-key" label={i.state === "done" ? "API key, to try failed ones again" : "API key"} hint="Of the same person on that server.">
              {(p) => <Input {...p} type="password" required autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />}
            </Field>
          </div>
          <Button type="submit" variant="outline" disabled={busy}>
            Go on
          </Button>
        </form>
      )}
      <Items orgId={orgId} slug={slug} i={i} />
      <ConfirmDialog open={undo} onOpenChange={setUndo} title="Undo this import?" description={undoText(i)} confirmLabel="Undo the import" onConfirm={() => act(() => client.photoImports.undo(orgId, id))} />
    </div>
  );
}

/** What became of each file, one list at a time. */
function Items({ orgId, slug, i }: { orgId: string; slug: string; i: PhotoImport }) {
  const { client } = useSession();
  const filters = itemFilters(i.counts);
  const [chosen, setChosen] = React.useState<ImportItemState | null>(null);
  const state = filters.find((f) => f.state === chosen)?.state ?? filters[0]?.state;
  const count = filters.find((f) => f.state === state)?.n;
  const [page, setPage] = React.useState<{ of: ImportItemState; items: ImportItem[]; cursor: string | null } | null>(null);
  const [error, setError] = React.useState<{ code: string; message: string } | null>(null);
  const asked = React.useRef(0);

  const load = React.useCallback(
    async (of: ImportItemState, cursor?: string) => {
      const mine = ++asked.current;
      const r = await wrap(() => client.photoImports.items(orgId, i.id, { state: of, ...(cursor ? { cursor } : {}) }));
      if (mine !== asked.current) return;
      if (!r.ok) return setError(r.error);
      setError(null);
      const { data, meta } = r.data;
      setPage((old) => ({ of, items: cursor && old?.of === of ? [...old.items, ...data] : data, cursor: meta?.cursor ?? null }));
    },
    [client, i.id, orgId],
  );
  // Read again as the numbers change, but not under someone who has gone further down.
  const deep = page !== null && page.of === state && page.items.length > 100;
  React.useEffect(() => {
    if (state && !deep) void load(state);
  }, [count, deep, load, state]);

  if (!state) return null;
  const items = page?.of === state ? page.items : null;
  return (
    <section aria-labelledby="files" className="space-y-3">
      <h2 id="files" className="text-lg font-semibold">
        Files
      </h2>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
        {filters.map((f) => (
          <button
            key={f.state}
            type="button"
            aria-pressed={state === f.state}
            onClick={() => setChosen(f.state)}
            className={cn("min-h-9 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", state === f.state ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:text-foreground")}
          >
            {f.label} <span className="tabular-nums">{f.n.toLocaleString("en-US")}</span>
          </button>
        ))}
      </div>
      {error && <Notice tone="error" action={<Button variant="outline" size="sm" onClick={() => void load(state)}>Try again</Button>}>{photosErrorMessage(error.code, error.message)}</Notice>}
      {!items ? (
        !error && <SkeletonTable rows={3} />
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {items.map((x, n) => (
            <li key={`${x.name}:${n}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-60">
                {x.assetId && x.state !== "undone" ? (
                  <Link href={`/orgs/${slug}/photos?photo=${x.assetId}`} className="break-all font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {x.name}
                  </Link>
                ) : (
                  <p className="break-all font-medium">{x.name}</p>
                )}
                {itemReason(x) && <p className={cn("text-xs", x.state === "failed" ? "text-destructive-text" : "text-muted-foreground")}>{itemReason(x)}</p>}
              </div>
              {x.sizeBytes > 0 && <span className="shrink-0 text-muted-foreground">{formatBytes(x.sizeBytes)}</span>}
              <Badge variant={ITEM_STATE[x.state].tone}>{ITEM_STATE[x.state].label}</Badge>
            </li>
          ))}
        </ul>
      )}
      {page?.cursor && page.of === state && (
        <Button variant="outline" onClick={() => void load(state, page.cursor!)}>
          Show more
        </Button>
      )}
    </section>
  );
}
