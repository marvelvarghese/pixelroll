"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { HardDrive, Plus } from "lucide-react";
import type { StorageConnection } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonTable } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LoadError, Meter, Notice, PageHeader, SectionTabs } from "@/components/photos/page-parts";
import { PROVIDER_NAMES, ROLE_LABEL, connectionStatus, spaceOf } from "@/components/photos/photos";
import { canManage } from "@/components/photos/problems";
import { SafetyCard } from "@/components/photos/safety-card";
import { useConnections, useStorageHealth } from "@/components/photos/storage-data";
import { storageTabs } from "@/components/photos/storage";

export default function StoragePage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const connections = useConnections(orgId);
  const health = useStorageHealth(orgId);
  const list = connections.data;
  const add = `/orgs/${slug}/storage/new`;

  return (
    <div className="space-y-6">
      <PageHeader title="Storage" description="Your photos live on storage you connect. PixelRoll only keeps track of them.">
        {manage && list && list.length > 0 && (
          <Button asChild>
            <Link href={add}>
              <Plus aria-hidden /> Add storage
            </Link>
          </Button>
        )}
      </PageHeader>
      <SectionTabs label="Storage" tabs={storageTabs(slug)} />

      {list && list.length > 0 && <SafetyCard health={health.data} connections={list} error={health.error} onRetry={health.reload} detailsHref={`/orgs/${slug}/storage/health`} />}
      {!manage && <Notice>You can see how storage is doing. Only owners and admins of this workspace can change it.</Notice>}

      {connections.error && <LoadError what="your storage" error={connections.error} onRetry={connections.reload} stale={list !== null} />}
      {list === null ? (
        connections.loading && <SkeletonTable rows={3} />
      ) : list.length === 0 ? (
        <EmptyState
          icon={HardDrive}
          title="No storage yet"
          description={manage ? "Connect a cloud drive, a bucket or your own server. The first one holds the main copy of your photos; add a second as a backup." : "Ask an owner or admin of this workspace to connect some. Photos can be added after that."}
          {...(manage ? { primaryAction: { label: "Add storage", href: add } } : {})}
        />
      ) : (
        <Table>
          <caption className="sr-only">Connected storage</caption>
          <TableHeader>
            <TableRow>
              <TableHead>Connection</TableHead>
              <TableHead className="hidden sm:table-cell">Used as</TableHead>
              <TableHead className="hidden sm:table-cell">Space</TableHead>
              <TableHead>Health</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((c) => (
              <ConnectionRow key={c.id} c={c} href={`/orgs/${slug}/storage/${c.id}`} />
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function ConnectionRow({ c, href }: { c: StorageConnection; href: string }) {
  const status = connectionStatus(c);
  const space = spaceOf(c);
  return (
    <TableRow className="relative">
      <TableCell>
        {/* The link covers the row, so all of it can be pressed. */}
        <Link className="break-words font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring" href={href}>
          {c.label}
        </Link>
        <div className="break-all text-xs text-muted-foreground">{[PROVIDER_NAMES[c.provider] ?? c.provider, c.account].filter(Boolean).join(" · ")}</div>
        <div className="text-xs text-muted-foreground sm:hidden">
          {ROLE_LABEL[c.role]} · {space.text}
        </div>
      </TableCell>
      <TableCell className="hidden sm:table-cell">{ROLE_LABEL[c.role]}</TableCell>
      <TableCell className="hidden min-w-44 sm:table-cell">
        <div className="space-y-1.5">
          <span>{space.text}</span>
          {space.share !== null && <Meter share={space.share} label={`Space used on ${c.label}`} />}
        </div>
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          <Badge variant={status.tone}>{status.label}</Badge>
          {c.nearlyFull && <Badge variant="warning">Nearly full</Badge>}
        </div>
      </TableCell>
    </TableRow>
  );
}
