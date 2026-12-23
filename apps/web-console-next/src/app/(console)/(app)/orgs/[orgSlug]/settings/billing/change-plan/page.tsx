"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/photos/page-parts";
import { OrgScope } from "@/components/shell/org-scope";
import { ChangePlanCards } from "@/components/billing/change-plan-cards";

export default function ChangePlanPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return (
    <OrgScope slug={slug}>
      {(org) => (
        <div className="space-y-6">
          <PageHeader title="Change plan" description="Choose another plan. You can change it again at any time." />
          <ChangePlanCards orgId={org.id} orgSlug={slug} />
        </div>
      )}
    </OrgScope>
  );
}
