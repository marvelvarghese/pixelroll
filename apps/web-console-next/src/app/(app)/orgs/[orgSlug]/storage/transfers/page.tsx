"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { ArrowRightLeft } from "lucide-react";
import type { StorageConnection, StorageTransfer } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { TRANSFER_KIND, TRANSFER_STATE, formatBytes, photosErrorMessage, transferDetail } from "@/components/photos/photos";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function TransfersPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const [transfers, setTransfers] = React.useState<StorageTransfer[] | null>(null);
  const [labels, setLabels] = React.useState<Map<string, string>>(new Map());
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const r = await wrap(() => client.photos.transfers(orgId, { limit: 100 }));
    if (r.ok) setTransfers(r.data);
    else setError(photosErrorMessage(r.error.code, r.error.message));
  }, [client, orgId]);

  React.useEffect(() => {
    void load();
    void wrap(() => client.photos.connections(orgId)).then((r) => r.ok && setLabels(new Map(r.data.map((c: StorageConnection) => [c.id, c.label]))));
  }, [client, load, orgId]);

  const going = transfers?.some((t) => t.state === "queued" || t.state === "running") ?? false;
  React.useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [going, load]);

  const act = async (t: StorageTransfer, action: "cancel" | "retry") => {
    setError(null);
    const r = await wrap(() => client.photos.transferAction(orgId, t.id, action));
    if (!r.ok) setError(photosErrorMessage(r.error.code, r.error.message));
    await load();
  };
  const label = (id: string) => labels.get(id) ?? "a removed connection";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Transfers</h1>
        <p className="text-sm text-muted-foreground">Files being copied or moved between your connections. They go on when you leave this page.</p>
      </div>
      {error && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          {error}
        </div>
      )}
      <Card>
        <CardContent className="p-0">
          {transfers === null ? (
            !error && <Skeleton className="m-4 h-40" />
          ) : transfers.length === 0 ? (
            <EmptyState icon={ArrowRightLeft} title="No transfers" description="Open a connection, browse its files and choose some to copy or move." primaryAction={{ label: "See connections", href: `/orgs/${slug}/storage` }} />
          ) : (
            <ul className="divide-y">
              {transfers.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                  <div className="min-w-0 flex-1 basis-60">
                    <div className="break-all font-medium">{t.from.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {TRANSFER_KIND[t.kind]} · {label(t.from.connectionId)} → {label(t.to.connectionId)} · {formatBytes(t.sizeBytes)}
                    </div>
                    <div className={t.state === "failed" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{transferDetail(t)}</div>
                  </div>
                  <Badge variant={TRANSFER_STATE[t.state].tone}>{TRANSFER_STATE[t.state].label}</Badge>
                  {t.state === "queued" && (
                    <Button variant="outline" size="sm" aria-label={`Cancel ${t.from.name}`} onClick={() => void act(t, "cancel")}>
                      Cancel
                    </Button>
                  )}
                  {t.state === "failed" && (
                    <Button variant="outline" size="sm" aria-label={`Try ${t.from.name} again`} onClick={() => void act(t, "retry")}>
                      Try again
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
