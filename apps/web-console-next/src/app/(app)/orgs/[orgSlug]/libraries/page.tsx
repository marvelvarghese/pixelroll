"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Library, Plus } from "lucide-react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonTable } from "@/components/ui/skeleton";
import { LIBRARY_ROLE } from "@/components/photos/library";
import { LoadError, PageHeader } from "@/components/photos/page-parts";
import { usePolicies, useTenant } from "@/components/photos/storage-data";

export default function LibrariesPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const tenant = useTenant(orgId);
  const policies = usePolicies(orgId);
  const policy = (l: PhotosLibrary) => {
    const p = l.policyId ? policies.data?.find((x) => x.id === l.policyId) : policies.data?.find((x) => x.isDefault);
    return p ? `Stored by “${p.name}”` : policies.data ? "Stored by what each connection is used for" : "";
  };
  const list = tenant.data?.libraries;
  return (
    <div className="space-y-6">
      <PageHeader title="Libraries" description="Your photos are in a library of your own. Nobody else sees it, not even an admin of this workspace, unless you let them in.">
        {list && (
          <Button asChild>
            <Link href={`/orgs/${slug}/libraries/new`}>
              <Plus aria-hidden /> New library
            </Link>
          </Button>
        )}
      </PageHeader>
      {tenant.error && <LoadError what="your libraries" error={tenant.error} onRetry={tenant.reload} stale={list !== undefined} />}
      {!list ? (
        tenant.loading && <SkeletonTable rows={2} />
      ) : list.length === 0 ? (
        <EmptyState icon={Library} title="No library yet" description="It is made the first time you open your photos." primaryAction={{ label: "Open photos", href: `/orgs/${slug}/photos` }} />
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {list.map((l) => (
            <li key={l.id} className="relative flex flex-wrap items-center justify-between gap-3 px-4 py-4 text-sm hover:bg-muted/30">
              <div className="min-w-0">
                <Link href={`/orgs/${slug}/libraries/${l.id}`} className="break-words font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">
                  {l.name}
                </Link>
                <p className="break-words text-muted-foreground">{[l.encryption ? "Encrypted" : null, policy(l)].filter(Boolean).join(" · ")}</p>
              </div>
              <Badge variant={l.role === "owner" ? "secondary" : "outline"}>{LIBRARY_ROLE[l.role].you}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
