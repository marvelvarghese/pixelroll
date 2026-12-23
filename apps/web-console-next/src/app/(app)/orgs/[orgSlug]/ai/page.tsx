"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import type { AiConnection, AiProviderManifest } from "@saas/contracts/photos-ai";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Skeleton } from "@/components/ui/skeleton";
import { AiConnectCard } from "@/components/photos/ai-connect-card";
import { AiConnectionsCard } from "@/components/photos/ai-connections-card";
import { AiLibraryCard } from "@/components/photos/ai-library-card";
import { AiPeopleCard } from "@/components/photos/ai-people-card";
import { AiResultsCard } from "@/components/photos/ai-results-card";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function AiPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const [libraries, setLibraries] = React.useState<PhotosLibrary[]>([]);
  // No model can read an encrypted one.
  const readable = libraries.filter((l) => !l.encryption);
  const [connections, setConnections] = React.useState<AiConnection[] | null>(null);
  const [providers, setProviders] = React.useState<AiProviderManifest[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const setup = await wrap(() => client.photos.setup(orgId));
    if (!setup.ok) return setError(setup.error.message);
    setLibraries(setup.data.libraries);
    const [c, p] = await Promise.all([wrap(() => client.photosAi.connections(orgId)), wrap(() => client.photosAi.providers(orgId))]);
    if (p.ok) setProviders(p.data);
    if (c.ok) setConnections(c.data);
    else setError(c.error.message);
  }, [client, orgId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const say = React.useCallback((v: { error?: string; notice?: string }) => {
    setError(v.error ?? null);
    setNotice(v.notice ?? null);
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">AI</h1>
        <p className="text-sm text-muted-foreground">
          PixelRoll has no AI of its own. Connect a model you trust, then choose what each library uses it for. Nothing is sent anywhere until you do both.
        </p>
      </div>
      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">{error}</div>}
      {notice && <div role="status" className="rounded-md border border-success/40 bg-success/10 px-4 py-3 text-sm">{notice}</div>}
      {connections === null ? (
        error === null && <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <AiConnectionsCard orgId={orgId} connections={connections} providers={providers} onSay={say} onChange={load} />
          {connections.length > 0 && readable.map((l) => <AiLibraryCard key={l.id} orgId={orgId} library={l} connections={connections} onSay={say} />)}
          {readable.map((l) => (
            <AiPeopleCard key={l.id} orgId={orgId} library={l} onSay={say} />
          ))}
          {readable.map((l) => (
            <AiResultsCard key={l.id} orgId={orgId} library={l} onSay={say} />
          ))}
          <AiConnectCard orgId={orgId} slug={slug} providers={providers} onSay={say} onConnected={load} />
        </>
      )}
    </div>
  );
}
