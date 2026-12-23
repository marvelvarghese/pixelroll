"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import type { RepairItem, RepairReason } from "@saas/contracts/placement";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError, Notice, PageHeader, SectionTabs } from "@/components/photos/page-parts";
import { photosErrorMessage } from "@/components/photos/photos";
import { PhotoImage } from "@/components/photos/photo-image";
import { canManage } from "@/components/photos/problems";
import { SafetyCard } from "@/components/photos/safety-card";
import { useConnections, useScrubs, useStorageAction, useStorageHealth } from "@/components/photos/storage-data";
import { plural, scrubText, storageTabs, waitingBy, type Waiting } from "@/components/photos/storage";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function HealthPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const { client } = useSession();
  const health = useStorageHealth(orgId);
  const connections = useConnections(orgId);
  const scrubs = useScrubs(orgId);
  const { busy, problem, run } = useStorageAction(orgId);
  const [asking, setAsking] = React.useState(false);
  const running = scrubs.data?.some((s) => !s.finishedAt) ?? false;
  // What a check finds shows in the numbers above as soon as it is found.
  const found = scrubs.data?.map((s) => `${s.id}${s.finishedAt}${s.missing}/${s.mismatch}/${s.repaired}`).join();
  const reload = React.useRef(health.reload);
  reload.current = health.reload;
  React.useEffect(() => reload.current(), [found]);
  const labels = new Map(connections.data?.map((c) => [c.id, c.label]));
  const waiting = health.data?.repairs ? waitingBy(health.data.repairs.byReason) : [];
  const trouble = connections.data?.filter((c) => c.breaker !== "closed" && c.state !== "removed") ?? [];
  const copies = scrubs.data?.find((s) => s.kind === "full" && !s.connectionId && s.finishedAt)?.checked;

  return (
    <div className="space-y-6">
      <PageHeader title="Storage" description="Your photos live on storage you connect. PixelRoll only keeps track of them.">
        {manage && (connections.data?.length ?? 0) > 0 && (
          <Button variant="outline" disabled={busy || running} onClick={() => setAsking(true)}>
            {running ? "Checking copies" : "Check all copies"}
          </Button>
        )}
      </PageHeader>
      <SectionTabs label="Storage" tabs={storageTabs(slug)} />
      {problem && <Notice tone="error">{problem.text}</Notice>}
      <SafetyCard health={health.data} connections={connections.data} error={health.error} onRetry={health.reload} />

      {trouble.map((c) => (
        <Notice
          key={c.id}
          tone="warning"
          title={c.breakerReason === "auth" ? `${c.label} no longer lets PixelRoll in` : `${c.label} does not answer`}
          action={
            <Button asChild variant="outline" size="sm">
              <Link href={`/orgs/${slug}/storage/${c.id}`}>{c.breakerReason === "auth" && manage ? "Reconnect" : "Look at it"}</Link>
            </Button>
          }
        >
          {c.breakerReason === "auth" ? "Copies on it count again once it is reconnected." : "PixelRoll keeps trying, and reads its photos from your other storage meanwhile."}
        </Notice>
      ))}

      <Card>
        <CardHeader>
          <CardTitle>Waiting for a copy</CardTitle>
          <CardDescription>Photos that should have another copy, most at risk first. PixelRoll works through them by itself.</CardDescription>
        </CardHeader>
        <CardContent>
          {!health.data ? (
            health.error ? <p className="text-sm text-muted-foreground">Could not be loaded.</p> : <Skeleton className="h-24" />
          ) : !health.data.repairs ? (
            <p className="text-sm">PixelRoll could not count them just now. It tries again by itself.</p>
          ) : waiting.length === 0 ? (
            <p className="flex items-center gap-2 text-sm">
              <ShieldCheck className="h-4 w-4 text-success-text" aria-hidden /> Nothing is waiting.
            </p>
          ) : (
            <ul className="divide-y">
              {waiting.map((w) => (
                <WaitingRow key={w.reason} orgId={orgId} slug={slug} w={w} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Checks of your copies</CardTitle>
          <CardDescription>Every week PixelRoll asks each service about every copy, and every day it reads a few files in full. A file over 4 GB is not read again: its size and the service&apos;s own checksum are compared. What it finds missing or damaged is made again from a good copy.</CardDescription>
        </CardHeader>
        <CardContent>
          {scrubs.error && !scrubs.data ? (
            <LoadError what="the checks" error={scrubs.error} onRetry={scrubs.reload} />
          ) : !scrubs.data ? (
            <Skeleton className="h-24" />
          ) : scrubs.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">None yet. The first one runs within a week.</p>
          ) : (
            <ul className="divide-y">
              {scrubs.data.slice(0, 10).map((s) => {
                const t = scrubText(s, (id) => labels.get(id) ?? "a removed connection");
                return (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm">
                    <div className="min-w-0 flex-1 basis-64">
                      <p className="break-words font-medium">{t.title}</p>
                      <p className="text-muted-foreground">
                        <time dateTime={s.startedAt}>{new Date(s.startedAt).toLocaleString()}</time> · {t.detail}
                      </p>
                    </div>
                    <Badge variant={t.tone}>{t.badge}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Check all copies now?"
        description={`PixelRoll asks each service about ${copies ? `some ${plural(copies, "copy", "copies")}` : "every copy"}. Nothing is moved or deleted; a copy that is missing or damaged is made again.`}
        confirmLabel="Check them"
        destructive={false}
        onConfirm={async () => void (await run(() => client.storagePlacement.startScrub(orgId), "The check has started."))}
      />
    </div>
  );
}

/** One reason, and the photos behind it when asked: only those this person may see. */
function WaitingRow({ orgId, slug, w }: { orgId: string; slug: string; w: Waiting }) {
  const { client } = useSession();
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<RepairItem[] | null>(null);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const id = React.useId();

  const more = async (after?: string) => {
    setError(null);
    setBusy(true);
    const r = await wrap(async () => {
      const found: RepairItem[] = [];
      // A page can hold none this person may see, and more can follow it.
      for (let next = after, pages = 0; ; pages++) {
        const page = await client.storagePlacement.repairs(orgId, { reason: w.reason as RepairReason, ...(next ? { cursor: next } : {}) });
        found.push(...page.data.items);
        const cursor = page.meta.cursor ?? null;
        if (found.length > 0 || !cursor || pages === 20) return { found, cursor };
        next = cursor;
      }
    });
    setBusy(false);
    if (!r.ok) return setError(photosErrorMessage(r.error.code, "These photos could not be loaded."));
    setItems((old) => (after && old ? [...old, ...r.data.found] : r.data.found));
    setCursor(r.data.cursor);
  };

  return (
    <li className="space-y-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        <div className="min-w-0 flex-1 basis-64">
          <p className="font-medium">
            {w.label}: {plural(w.count, "photo")}
          </p>
          <p className="text-muted-foreground">{w.help}</p>
        </div>
        {w.needsYou && <Badge variant="warning">Needs you</Badge>}
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
            if (!open && !busy) void more();
          }}
        >
          {open ? "Hide" : "Show"}
          <span className="sr-only"> photos: {w.label}</span>
        </Button>
      </div>
      <div id={id} hidden={!open} className="space-y-3">
        {error && <Notice tone="error">{error}</Notice>}
        {items === null ? (
          !error && <Skeleton className="h-20" />
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">None of these are photos you can see.</p>
        ) : (
          <ul className="grid grid-cols-4 gap-2 sm:grid-cols-8 lg:grid-cols-10">
            {items.map((i) => (
              <li key={i.assetId}>
                <Link href={`/orgs/${slug}/photos?photo=${i.assetId}`} className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Photo with ${plural(i.held, "good copy", "good copies")}, ${i.missing} missing`}>
                  <PhotoImage orgId={orgId} assetId={i.assetId} alt="" className="aspect-square w-full" />
                </Link>
              </li>
            ))}
          </ul>
        )}
        {cursor && (
          <Button variant="outline" size="sm" loading={busy} onClick={() => void more(cursor)}>
            Show more
          </Button>
        )}
      </div>
    </li>
  );
}
