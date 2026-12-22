"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { Smartphone, Pause, Play, Trash2 } from "lucide-react";
import type { ImmichAppPassword, ImmichServer, ImmichSession } from "@saas/sdk";
import { OrgScope } from "@/components/shell/org-scope";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { CopyButton } from "@/components/ui/copy-button";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { appSteps, qrModules, qrPath, slugPreview } from "@/components/photos/immich";

export default function ImmichPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} />}</OrgScope>;
}

function Inner({ orgId }: { orgId: string }) {
  const { client } = useSession();
  const [servers, setServers] = React.useState<ImmichServer[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    const setup = await wrap(() => client.photos.setup(orgId));
    if (!setup.ok) return setError(setup.error.message);
    const r = await wrap(() => client.immichServers.list(orgId));
    if (r.ok) setServers(r.data);
    else setError(r.error.message);
  }, [client, orgId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await wrap(() => client.immichServers.create(orgId, { name: name.trim() }));
    setBusy(false);
    if (!r.ok) return setError(r.error.code === "hostname_taken" ? "That name is taken. Try another." : r.error.message);
    setName("");
    await load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Immich app</h1>
        <p className="text-sm text-muted-foreground">
          Use the official Immich mobile app with your PixelRoll library. PixelRoll runs a virtual Immich server for it; your photos stay where they are.
        </p>
      </div>
      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">{error}</div>}

      {servers === null ? (
        <Skeleton className="h-48 w-full" />
      ) : servers.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Create your Immich server</CardTitle>
            <CardDescription>Give it a name. It gets its own address for the app.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void create(e)}>
              <div className="space-y-1">
                <Label htmlFor="ims-name">Name</Label>
                <Input id="ims-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Family photos" />
                {name.trim() && <p className="text-xs text-muted-foreground">Address name: {slugPreview(name)}</p>}
              </div>
              <Button type="submit" disabled={busy || slugPreview(name).length < 3}>
                {busy ? "Creating…" : "Create server"}
              </Button>
            </form>
          </CardContent>
        </Card>
      ) : (
        servers.map((s) => <Server key={s.id} orgId={orgId} server={s} onChange={load} />)
      )}
      {servers?.length === 0 && <EmptyState icon={Smartphone} title="No Immich server yet" description="Create one above, then point the app at its address." />}
    </div>
  );
}

function Server({ orgId, server, onChange }: { orgId: string; server: ImmichServer; onChange: () => Promise<void> }) {
  const { client } = useSession();
  const [sessions, setSessions] = React.useState<ImmichSession[] | null>(null);
  const modules = React.useMemo(() => qrModules(server.url), [server.url]);

  React.useEffect(() => {
    void wrap(() => client.immichServers.sessions(orgId, server.id)).then((r) => setSessions(r.ok ? r.data : []));
  }, [client, orgId, server.id]);

  const act = async (fn: () => Promise<unknown>) => {
    await wrap(fn);
    await onChange();
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="flex items-center gap-2">
            {server.name}
            <Badge variant={server.state === "active" ? "success" : "secondary"}>{server.state === "active" ? "Active" : "Paused"}</Badge>
          </CardTitle>
          <CardDescription>For Immich app {server.appVersion}</CardDescription>
        </div>
        <div className="flex gap-2">
          {server.state === "active" ? (
            <Button variant="outline" size="sm" onClick={() => void act(() => client.immichServers.pause(orgId, server.id))}>
              <Pause className="mr-1 h-4 w-4" /> Pause
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => void act(() => client.immichServers.resume(orgId, server.id))}>
              <Play className="mr-1 h-4 w-4" /> Resume
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-label="Delete server"
            onClick={() => {
              if (window.confirm(`Delete ${server.name}? Phones signed in to it are signed out. Your photos are not touched.`)) void act(() => client.immichServers.remove(orgId, server.id));
            }}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-[auto,1fr]">
        <svg viewBox={`-2 -2 ${modules.length + 4} ${modules.length + 4}`} className="h-44 w-44 rounded bg-white" role="img" aria-label={`QR code for ${server.url}`}>
          <path d={qrPath(modules)} fill="#000" shapeRendering="crispEdges" />
        </svg>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label>Server address</Label>
            <div className="flex items-center gap-2">
              <code className="rounded bg-muted px-2 py-1 text-sm break-all">{server.url}</code>
              <CopyButton value={server.url} />
            </div>
          </div>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            {appSteps(server.url, server.appVersion).map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <AppPasswords orgId={orgId} serverId={server.id} />
          <div>
            <h3 className="mb-1 text-sm font-medium">Signed-in devices</h3>
            {sessions === null ? (
              <Skeleton className="h-6 w-40" />
            ) : sessions.length === 0 ? (
              <p className="text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {sessions.map((x) => (
                  <li key={x.id} className="flex items-center gap-2">
                    {x.deviceType ?? "Device"}, last seen {new Date(x.lastSeenAt).toLocaleString()}
                    <Button variant="link" size="sm" onClick={() => void act(() => client.immichServers.revokeSession(orgId, server.id, x.id))}>
                      Sign out
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function AppPasswords({ orgId, serverId }: { orgId: string; serverId: string }) {
  const { client } = useSession();
  const [list, setList] = React.useState<ImmichAppPassword[] | null>(null);
  const [fresh, setFresh] = React.useState<{ email: string; password: string } | null>(null);
  const [label, setLabel] = React.useState("");
  const load = React.useCallback(async () => {
    const r = await wrap(() => client.immichServers.appPasswords(orgId, serverId));
    setList(r.ok ? r.data : []);
  }, [client, orgId, serverId]);
  React.useEffect(() => {
    void load();
  }, [load]);
  const create = async () => {
    const r = await wrap(() => client.immichServers.createAppPassword(orgId, serverId, label.trim() || "Immich app"));
    if (r.ok) setFresh({ email: r.data.email, password: r.data.password });
    setLabel("");
    await load();
  };
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">App passwords</h3>
      <p className="text-xs text-muted-foreground">PixelRoll signs you in with an emailed code, so the app needs a password of its own. Make one per phone.</p>
      {fresh && (
        <div role="status" className="rounded-md border border-success/40 bg-success/10 p-3 text-sm">
          <p className="mb-1">Sign in to the app with <strong>{fresh.email}</strong> and this password. It is shown only once.</p>
          <div className="flex items-center gap-2">
            <code className="rounded bg-muted px-2 py-1 text-base tracking-wide">{fresh.password}</code>
            <CopyButton value={fresh.password} />
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <Input aria-label="App password name" className="w-48" placeholder="My phone" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Button size="sm" onClick={() => void create()}>
          Create app password
        </Button>
      </div>
      {list && list.length > 0 && (
        <ul className="space-y-1 text-sm">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-2">
              {p.label} · {p.lastUsedAt ? `last used ${new Date(p.lastUsedAt).toLocaleDateString()}` : "not used yet"}
              <Button variant="link" size="sm" onClick={() => void wrap(() => client.immichServers.deleteAppPassword(orgId, serverId, p.id)).then(load)}>
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
