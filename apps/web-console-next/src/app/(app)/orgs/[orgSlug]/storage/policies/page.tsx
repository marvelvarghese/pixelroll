"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Plus, Split } from "lucide-react";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonTable } from "@/components/ui/skeleton";
import { LoadError, PageHeader, SectionTabs } from "@/components/photos/page-parts";
import { ruleText } from "@/components/photos/policy";
import { usePolicyNames } from "@/components/photos/policy-names";
import { canManage } from "@/components/photos/problems";
import { usePolicies, useTenant } from "@/components/photos/storage-data";
import { plural, storageTabs } from "@/components/photos/storage";

export default function PoliciesPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const policies = usePolicies(orgId);
  const tenant = useTenant(orgId);
  const names = usePolicyNames(orgId);
  const at = `/orgs/${slug}/storage/policies`;
  const list = policies.data;
  return (
    <div className="space-y-6">
      <PageHeader title="Storage" description="Your photos live on storage you connect. PixelRoll only keeps track of them.">
        {manage && list && list.length > 0 && (
          <Button asChild>
            <Link href={`${at}/new`}>
              <Plus aria-hidden /> New policy
            </Link>
          </Button>
        )}
      </PageHeader>
      <SectionTabs label="Storage" tabs={storageTabs(slug)} />
      <p className="max-w-2xl text-sm text-muted-foreground">A policy says how many copies a photo gets, and where. Without one, every photo has a copy on a primary connection and one on each backup.</p>
      {policies.error && <LoadError what="the policies" error={policies.error} onRetry={policies.reload} stale={list !== null} />}
      {list === null ? (
        policies.loading && <SkeletonTable rows={2} />
      ) : list.length === 0 ? (
        <EmptyState icon={Split} title="No policies yet" description={manage ? "You do not need one to be safe: a primary and a backup are enough. Make one for finer rules, such as more copies of favourites." : "Owners and admins can make them."} {...(manage ? { primaryAction: { label: "New policy", href: `${at}/new` } } : {})} />
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {list.map((p) => {
            const used = tenant.data?.libraries.filter((l) => l.policyId === p.id) ?? [];
            return (
              <li key={p.id} className="relative space-y-2 px-4 py-4 text-sm hover:bg-muted/30">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`${at}/${p.id}`} className="break-words font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">
                    {p.name}
                  </Link>
                  {p.isDefault && <Badge variant="secondary">Used unless a library says otherwise</Badge>}
                  {used.map((l) => (
                    <Badge key={l.id} variant="outline">
                      {l.name}
                    </Badge>
                  ))}
                  {p.warnings.length > 0 && <Badge variant="warning">{plural(p.warnings.length, "warning")}</Badge>}
                </div>
                <ol className="space-y-0.5 text-muted-foreground">
                  {p.rules.slice(0, 3).map((r, i) => (
                    <li key={i} className="break-words">
                      {ruleText(r, names)}
                    </li>
                  ))}
                  {p.rules.length > 3 && <li>And {plural(p.rules.length - 3, "more rule", "more rules")}.</li>}
                </ol>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
