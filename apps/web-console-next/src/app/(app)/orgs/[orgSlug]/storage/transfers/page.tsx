"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { ArrowRight, ArrowRightLeft } from "lucide-react";
import type { StorageTransfer } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonTable } from "@/components/ui/skeleton";
import { LoadError, Notice, PageHeader, SectionTabs } from "@/components/photos/page-parts";
import { TRANSFER_KIND, TRANSFER_STATE, fileName, formatBytes, transferDetail } from "@/components/photos/photos";
import { canManage } from "@/components/photos/problems";
import { useConnections, usePhotosQuery, useStorageAction } from "@/components/photos/storage-data";
import { TRANSFER_FILTERS, inFilter, plural, storageTabs, type TransferFilter } from "@/components/photos/storage";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";

const MOST = 200;

export default function TransfersPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const { client } = useSession();
  const [filter, setFilter] = React.useState<TransferFilter>("all");
  const { busy, problem, run } = useStorageAction(orgId);
  const connections = useConnections(orgId);
  const transfers = usePhotosQuery(orgId, ["storage", "transfers"], () => client.photos.transfers(orgId, { limit: MOST }), { enabled: manage, poll: (all) => (all?.some((t) => inFilter(t, "going")) ? 4000 : false) });
  const labels = new Map(connections.data?.map((c) => [c.id, c.label]));
  const label = (id: string) => labels.get(id) ?? (connections.data ? "a removed connection" : "…");
  const all = transfers.data;
  const shown = all?.filter((t) => inFilter(t, filter)) ?? [];
  const failed = all?.filter((t) => t.state === "failed") ?? [];

  const retryAll = async () => {
    let refused = 0;
    await run(
      async () => {
        for (const t of failed) {
          try {
            await client.photos.transferAction(orgId, t.id, "retry");
          } catch (e) {
            // One that is gone or already going does not keep the others waiting.
            const { code } = e as { code?: string };
            if (code !== "conflict" && code !== "not_found") throw e;
            refused++;
          }
        }
      },
      () => (refused === failed.length ? "None of them could be tried again." : refused ? `${plural(failed.length - refused, "file")} tried again, ${refused} could not be.` : null),
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Storage" description="Your photos live on storage you connect. PixelRoll only keeps track of them." />
      <SectionTabs label="Storage" tabs={storageTabs(slug)} />
      {!manage ? (
        <Notice tone="warning">Transfers name the files on your storage, so only owners and admins of this workspace see them.</Notice>
      ) : (
        <>
          <p className="max-w-2xl text-sm text-muted-foreground">Files on their way between your connections: those you copy or move, and those PixelRoll copies to keep photos safe. They go on when you leave this page.</p>
          {problem && <Notice tone="error">{problem.text}</Notice>}
          {transfers.error && <LoadError what="the transfers" error={transfers.error} onRetry={transfers.reload} stale={all !== null} />}
          {all === null ? (
            transfers.loading && <SkeletonTable rows={4} />
          ) : all.length === 0 ? (
            <EmptyState icon={ArrowRightLeft} title="No transfers" description="Open a connection, browse its files, and choose some to copy or move." primaryAction={{ label: "See connections", href: `/orgs/${slug}/storage` }} />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
                  {TRANSFER_FILTERS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={filter === f.id}
                      onClick={() => setFilter(f.id)}
                      className={cn("min-h-9 rounded-full border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", filter === f.id ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:text-foreground")}
                    >
                      {f.label} <span className="tabular-nums">{all.filter((t) => inFilter(t, f.id)).length}</span>
                    </button>
                  ))}
                </div>
                {failed.length > 1 && (
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void retryAll()}>
                    Try all {failed.length} again
                  </Button>
                )}
              </div>
              {shown.length === 0 ? <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">None of these.</p> : <TransferList items={shown} label={label} busy={busy} act={(t, a) => void run(() => client.photos.transferAction(orgId, t.id, a))} />}
              {all.length === MOST && <p className="text-sm text-muted-foreground">These are the latest {MOST}.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TransferList({ items, label, busy, act }: { items: StorageTransfer[]; label: (id: string) => string; busy: boolean; act: (t: StorageTransfer, action: "cancel" | "retry") => void }) {
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {items.map((t) => {
        const detail = transferDetail(t);
        const name = fileName(t.from.name);
        return (
          <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1 basis-60 space-y-0.5">
              <p className="break-all font-medium">{name}</p>
              <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                {TRANSFER_KIND[t.kind]}, {formatBytes(t.sizeBytes)}: {label(t.from.connectionId)}
                <ArrowRight className="h-3 w-3" aria-label="to" />
                {label(t.to.connectionId)}
              </p>
              {detail && <p className={cn("text-xs", t.state === "failed" ? "text-destructive-text" : "text-muted-foreground")}>{detail}</p>}
            </div>
            <Badge variant={TRANSFER_STATE[t.state].tone}>{TRANSFER_STATE[t.state].label}</Badge>
            {t.state === "queued" && (
              <Button variant="outline" size="sm" disabled={busy} aria-label={`Cancel ${name}`} onClick={() => act(t, "cancel")}>
                Cancel
              </Button>
            )}
            {t.state === "failed" && (
              <Button variant="outline" size="sm" disabled={busy} aria-label={`Try ${name} again`} onClick={() => act(t, "retry")}>
                Try again
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
