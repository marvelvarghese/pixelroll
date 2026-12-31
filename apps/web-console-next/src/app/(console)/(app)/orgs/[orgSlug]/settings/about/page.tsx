"use client";

import { useParams } from "next/navigation";
import { SettingsCard } from "@/components/settings/settings-card";
import { OrgScope } from "@/components/shell/org-scope";
import { PageHeader } from "@/components/photos/page-parts";
import { appConfig } from "@/lib/app-config";

export default function AboutPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  const { productName, productDescription, deployEnv } = appConfig();
  return (
    <OrgScope slug={slug}>
      {() => (
        <div className="space-y-6">
          <PageHeader title="About" />
          <SettingsCard title={productName} description={productDescription}>
            {deployEnv && deployEnv !== "prod" && <p className="text-sm">This is a test version.</p>}
            <p className="text-sm">It is free software: anybody may read it, change it and run their own. Its licence and its source are below.</p>
          </SettingsCard>
        </div>
      )}
    </OrgScope>
  );
}
