"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Smartphone } from "lucide-react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import type { ImmichServer } from "@saas/sdk";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { immichErrorMessage, newServerForm, peopleChoices, serverSummary, type PersonChoice, type ServerForm } from "@/components/photos/immich";
import { Notice } from "@/components/photos/immich-notice";
import { ImmichServerForm } from "@/components/photos/immich-server-form";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function ImmichServersPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const router = useRouter();
  const [servers, setServers] = React.useState<ImmichServer[] | null>(null);
  const [libraries, setLibraries] = React.useState<PhotosLibrary[]>([]);
  const [people, setPeople] = React.useState<PersonChoice[]>([]);
  /** An owner or admin of the workspace, who alone may create a server. */
  const [manager, setManager] = React.useState(false);
  const [me, setMe] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<ServerForm | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    void (async () => {
      const setup = await wrap(() => client.photos.setup(orgId));
      if (!setup.ok) return setError(setup.error.message);
      setLibraries(setup.data.libraries);
      const [list, members, me] = await Promise.all([wrap(() => client.immichServers.list(orgId)), wrap(async () => (await client.memberships.listMembers(orgId)).members), wrap(() => client.auth.getSession())]);
      if (!list.ok) return setError(immichErrorMessage(list.error.code, list.error.message));
      setServers(list.data);
      const everyone = members.ok ? members.data : [];
      setMe(me.ok ? me.data.user.id : null);
      setPeople(peopleChoices(everyone, [], me.ok ? me.data.user.id : null));
      const mine = me.ok ? everyone.find((m) => m.subjectId === me.data.user.id) : undefined;
      setManager(list.data.some((s) => s.canManage) || Boolean(mine?.roles.some((r) => r.scopeKind === "organization" && (r.role === "owner" || r.role === "admin"))));
    })();
  }, [client, orgId]);

  const create = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    const r = await wrap(() =>
      client.immichServers.create(orgId, { name: form.name.trim(), libraryIds: form.libraryIds, access: form.access, ...(form.access === "members" ? { members: Object.entries(form.people).map(([userId, role]) => ({ userId, role })) } : {}) }),
    );
    if (r.ok) return router.push(`/orgs/${slug}/immich/${r.data.id}`);
    setBusy(false);
    setError(r.error.code === "hostname_taken" ? "That name is taken. Try another." : immichErrorMessage(r.error.code, r.error.message));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-2xl">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">Immich servers</h1>
          <p className="text-sm text-muted-foreground">Use the official Immich app with your PixelRoll photos. Each server has its own address, libraries and people; the photos stay where they are.</p>
        </div>
        {manager && servers !== null && servers.length > 0 && !form && <Button onClick={() => setForm(newServerForm(libraries, me))}>Create server</Button>}
      </div>
      <Notice error={error} />
      {form && (
        <Card>
          <CardHeader>
            <CardTitle>Create an Immich server</CardTitle>
            <CardDescription>You can change all of this later.</CardDescription>
          </CardHeader>
          <CardContent>
            <ImmichServerForm value={form} onChange={setForm} libraries={libraries} people={people} busy={busy} submitLabel="Create server" onSubmit={() => void create()} onCancel={() => setForm(null)} />
          </CardContent>
        </Card>
      )}
      {servers === null ? (
        !error && <Skeleton className="h-48 w-full" />
      ) : servers.length === 0 ? (
        !form && (
          <EmptyState
            icon={Smartphone}
            title="No Immich server yet"
            description={manager ? "Create one, then point the Immich app at its address." : "An owner or admin of this workspace can create one."}
            {...(manager ? { primaryAction: { label: "Create server", onClick: () => setForm(newServerForm(libraries, me)) } } : {})}
          />
        )
      ) : (
        <ul className="space-y-3">
          {servers.map((s) => (
            <li key={s.id}>
              <Link href={`/orgs/${slug}/immich/${s.id}`} className="block rounded-xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-medium">{s.name}</span>
                  <Badge variant={s.state === "active" ? "success" : "secondary"}>{s.state === "active" ? "Active" : "Paused"}</Badge>
                </div>
                <p className="break-all text-sm">{s.url}</p>
                <p className="text-sm text-muted-foreground">{serverSummary(s)}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
