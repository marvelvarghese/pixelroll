"use client";

import * as React from "react";
import { PageHeader } from "@/components/photos/page-parts";
import { useParams } from "next/navigation";
import { OrgScope } from "@/components/shell/org-scope";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ConfigSurface } from "@/components/config/config-surface";

export default function ConfigPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return (
    <OrgScope slug={slug}>
      {(org) => (
        <div className="space-y-5">
          <PageHeader title="Config" description="Settings and switches of this workspace, for whoever knows what they do." />

          <ConfigSurface scope={{ kind: "organization", orgId: org.id }} />

          <Card>
            <CardHeader>
              <CardTitle>What this workspace is called in the API</CardTitle>
              <CardDescription>These do not change.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Name</dt>
                  <dd className="font-medium">{org.name}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Slug</dt>
                  <dd>
                    <Badge variant="secondary">{org.slug}</Badge>
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">ID</dt>
                  <dd className="font-mono text-xs break-all">{org.id}</dd>
                </div>
              </dl>
            </CardContent>
          </Card>
        </div>
      )}
    </OrgScope>
  );
}
