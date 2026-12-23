"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import type { PublicOrganization } from "@saas/contracts/membership";
import { OrgScope } from "@/components/shell/org-scope";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError, PageHeader, SectionTabs } from "./page-parts";
import { photoTabs } from "./photo-tabs";
import { useTenant } from "./storage-data";

/**
 * A page about a workspace's photos: what `children` makes for the workspace,
 * once its photos are set up, which the first visit does. Before that every
 * question about them is refused. `bare`: a page that asks none.
 */
export function PhotosPage({ children, bare = false }: { children: (org: PublicOrganization, slug: string) => React.ReactNode; bare?: boolean }) {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => (bare ? children(org, slug) : <SetUp orgId={org.id}>{() => children(org, slug)}</SetUp>)}</OrgScope>;
}

function SetUp({ orgId, children }: { orgId: string; children: () => React.ReactNode }) {
  const tenant = useTenant(orgId);
  if (tenant.data) return children();
  if (tenant.error) return <LoadError what="your photos" error={tenant.error} onRetry={tenant.reload} />;
  return (
    <div role="status" aria-label="Loading" className="space-y-4">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

export function PhotosHead({ slug, title, description, children }: { slug: string; title: string; description?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <>
      <PageHeader title={title} description={description}>
        {children}
      </PageHeader>
      <SectionTabs label="Photos" tabs={photoTabs(slug)} />
    </>
  );
}
