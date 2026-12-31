"use client";

import * as React from "react";
import { PageHeader } from "@/components/photos/page-parts";
import { useParams } from "next/navigation";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CopyButton } from "@/components/ui/copy-button";
import { SettingsCard } from "@/components/settings/settings-card";
import { appConfig } from "@/lib/app-config";
import { TENANT_NOUN } from "@/lib/solo-mode";

export default function OrgSettingsPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner org={org} />}</OrgScope>;
}

function Inner({ org }: { org: { id: string; name: string; slug: string } }) {
  // Solo relabels the tenant noun: in M0 the org reads as the user's "Account".
  const noun = TENANT_NOUN; // "Organization" (baseline) | "Account" (solo)
  const nounLower = noun.toLowerCase();
  return (
    <div className="space-y-6">
      <PageHeader title="Workspace" />
      <SettingsCard
        title={`${noun} name`}
        footerHint={`Cannot be renamed yet.`}
      >
        <Input value={org.name} disabled className="max-w-md" aria-label={`${noun} name`} />
      </SettingsCard>

      <SettingsCard
        title="Address"
      >
        <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full max-w-md items-stretch overflow-hidden rounded-md border bg-muted/40">
          <span className="select-none border-r px-3 py-2 text-sm text-muted-foreground">
            /orgs/
          </span>
          <input
            value={org.slug}
            disabled
            aria-label={`${noun} slug`}
            className="w-full bg-transparent px-3 py-2 text-sm text-foreground outline-none"
          />
        </div>
          <CopyButton value={org.slug} />
        </div>
      </SettingsCard>

      <SettingsCard
        title={`${noun} ID`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input value={org.id} disabled className="max-w-md font-mono text-xs" aria-label={`${noun} ID`} />
          <CopyButton value={org.id} />
        </div>
      </SettingsCard>

      <SettingsCard
        tone="danger"
        title={`Delete this ${nounLower}`}
        description={`Everything ${appConfig().productName} knows about its photos goes with it. It cannot be undone.`}
        footerHint={`Support does this.`}
        footerAction={
          <Button variant="outline" size="sm" disabled>
            Delete…
          </Button>
        }
      />
    </div>
  );
}
