"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError, Notice, PageHeader } from "@/components/photos/page-parts";
import { PolicyEditor } from "@/components/photos/policy-editor";
import { ruleText, warningText } from "@/components/photos/policy";
import { usePolicyNames } from "@/components/photos/policy-names";
import { canManage } from "@/components/photos/problems";
import { useConnections, usePolicies, usePools } from "@/components/photos/storage-data";

/** One policy, or with `new` in its place, one that is being made. */
export default function PolicyPage() {
  const params = useParams<{ orgSlug: string; policyId: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} id={params?.policyId ?? ""} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, id, manage }: { orgId: string; slug: string; id: string; manage: boolean }) {
  const policies = usePolicies(orgId);
  const pools = usePools(orgId);
  const connections = useConnections(orgId);
  const names = usePolicyNames(orgId);
  const list = `/orgs/${slug}/storage/policies`;
  const failed = policies.error ?? pools.error ?? connections.error;
  if (!policies.data || !pools.data || !connections.data) {
    return (
      <div className="space-y-6">
        <PageHeader title="Policy" />
        {failed ? <LoadError what="this policy" error={failed} onRetry={() => (policies.reload(), pools.reload(), connections.reload())} /> : <Skeleton className="h-72 rounded-xl" />}
      </div>
    );
  }
  const policy = policies.data.find((p) => p.id === id) ?? null;
  if (id !== "new" && !policy) {
    return (
      <div className="space-y-6">
        <PageHeader title="Policy" />
        <Notice tone="warning" action={<Button asChild variant="outline" size="sm"><Link href={list}>All policies</Link></Button>}>
          This policy is not there any more. Somebody may have deleted it.
        </Notice>
      </div>
    );
  }
  if (!manage) {
    return (
      <div className="space-y-6">
        <PageHeader title={policy?.name ?? "New policy"} />
        <Notice>Only owners and admins of this workspace can change policies.</Notice>
        {policy && (
          <ol className="list-inside list-decimal space-y-2 text-sm">
            {policy.rules.map((r, i) => (
              <li key={i}>{ruleText(r, names)}</li>
            ))}
          </ol>
        )}
        {policy?.warnings.map((w) => (
          <Notice key={w.at + w.problem} tone="warning">
            {warningText(w)}
          </Notice>
        ))}
      </div>
    );
  }
  return <PolicyEditor key={policy ? `${policy.id}.${policy.version}` : "new"} orgId={orgId} slug={slug} policy={policy} any={policies.data[0]?.id ?? null} pools={pools.data} connections={connections.data} />;
}
