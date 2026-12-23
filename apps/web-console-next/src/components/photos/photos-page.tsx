"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import type { PublicOrganization } from "@saas/contracts/membership";
import { OrgScope } from "@/components/shell/org-scope";
import { PageHeader, SectionTabs } from "./page-parts";
import { photoTabs } from "./photo-tabs";

/** A page of the Photos area: its heading, the tabs, and what `children` makes for the workspace. */
export function PhotosPage({ children }: { children: (org: PublicOrganization, slug: string) => React.ReactNode }) {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => children(org, slug)}</OrgScope>;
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
