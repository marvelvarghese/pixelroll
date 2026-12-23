"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { SkeletonTable } from "@/components/ui/skeleton";
import { ImportForm } from "@/components/photos/import-form";
import { importable, libraryFor, importCounts, importName, importStatus, isGoing, readGoogleReturn } from "@/components/photos/imports";
import { LoadError, Notice, PageHeader } from "@/components/photos/page-parts";
import { canManage } from "@/components/photos/problems";
import { useConnections, usePhotosQuery, useStorageAction, useTenant } from "@/components/photos/storage-data";
import { useSession } from "@/lib/session";

export default function ImportPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const { client } = useSession();
  const router = useRouter();
  const tenant = useTenant(orgId);
  const connections = useConnections(orgId);
  const imports = usePhotosQuery(orgId, ["imports"], () => client.photoImports.list(orgId), { poll: (all) => (all?.some(isGoing) ? 4000 : false) });
  const { problem, run } = useStorageAction(orgId);
  const [refused, setRefused] = React.useState<string | null>(null);
  const editable = tenant.data && importable(tenant.data.libraries);
  const encrypted = tenant.data?.libraries.some((l) => l.role !== "viewer" && l.encryption) ?? false;
  const label = (id: string) => connections.data?.find((c) => c.id === id)?.label ?? (connections.data ? "removed storage" : "…");
  const goTo = React.useCallback((id: string) => router.push(`/orgs/${slug}/import/${id}`), [router, slug]);

  // Back from Google: the sign-in is used once, and is not left in the address bar.
  const returned = React.useRef(false);
  React.useEffect(() => {
    if (returned.current || !editable) return;
    const back = readGoogleReturn(window.location.search);
    if (!back) return;
    returned.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    if ("error" in back) return setRefused(back.error);
    const library = libraryFor(editable, back.library);
    if (!library) return setRefused("Nothing was imported: photos cannot be added to the library you chose any more. Choose another one and sign in to Google again.");
    void run(() => client.photoImports.start(orgId, library, { kind: "picker", credential: back.credential })).then((r) => r.ok && goTo(r.data.id));
  }, [client, editable, goTo, orgId, run]);

  const list = imports.data;
  return (
    <div className="space-y-6">
      <PageHeader title="Import" description="Bring in photos you have elsewhere. An import goes on when you leave this page, and can be stopped and taken up again." />
      {(refused ?? problem) && <Notice tone="error">{refused ?? problem?.text}</Notice>}
      {(tenant.error ?? connections.error) && <LoadError what="your libraries and storage" error={(tenant.error ?? connections.error)!} onRetry={tenant.error ? tenant.reload : connections.reload} stale={editable !== undefined && connections.data !== null} />}
      {editable && connections.data ? (
        editable.length ? (
          <>
            {encrypted && <Notice>Encrypted libraries are not offered here: photos are added to them on their own page, where they are encrypted first.</Notice>}
            <ImportForm orgId={orgId} slug={slug} manage={manage} libraries={editable} connections={connections.data} onStarted={(i) => goTo(i.id)} />
          </>
        ) : (
          <Notice tone="warning">{encrypted ? "Your libraries are encrypted, and an import cannot encrypt what it brings. Make a library that is not encrypted to import into." : "You can only look at the libraries you are in. Ask the owner of one to let you add photos."}</Notice>
        )
      ) : (
        (tenant.loading || connections.loading) && <SkeletonTable rows={4} />
      )}
      {imports.error && <LoadError what="your imports" error={imports.error} onRetry={imports.reload} stale={list !== null} />}
      {list && list.length > 0 && (
        <section aria-labelledby="imports" className="space-y-3">
          <h2 id="imports" className="text-lg font-semibold">
            Your imports
          </h2>
          <ul className="divide-y rounded-lg border bg-card">
            {list.map((i) => {
              const status = importStatus(i);
              return (
                <li key={i.id} className="relative flex flex-wrap items-center justify-between gap-3 px-4 py-4 text-sm hover:bg-muted/30">
                  <div className="min-w-0 flex-1 basis-60">
                    <Link href={`/orgs/${slug}/import/${i.id}`} className="break-words font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">
                      {importName(i, label)}
                    </Link>
                    <p className="text-muted-foreground">
                      {new Date(i.createdAt).toLocaleDateString()}: {importCounts(i)}
                    </p>
                  </div>
                  <Badge variant={status.tone}>{status.label}</Badge>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
