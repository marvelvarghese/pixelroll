"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { PhotosLibrary } from "@saas/contracts/photos";
import type { ImmichServer, ImmichSession, PublicMember } from "@saas/sdk";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { deviceLabel, formOf, formPatch, immichErrorMessage, leftOut, peopleChoices, serverSummary, type ServerForm } from "@/components/photos/immich";
import { ImmichConnectCard } from "@/components/photos/immich-connect-card";
import { ImmichHostnameCard } from "@/components/photos/immich-hostname-card";
import { Notice } from "@/components/photos/immich-notice";
import { ImmichSecretsCard } from "@/components/photos/immich-secrets-card";
import { ImmichServerForm } from "@/components/photos/immich-server-form";
import { wrap, type ApiResult } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function ImmichServerPage() {
  const params = useParams<{ orgSlug: string; serverId: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} id={params?.serverId ?? ""} />}</OrgScope>;
}

const day = (iso: string) => new Date(iso).toLocaleDateString();

function Inner({ orgId, slug, id }: { orgId: string; slug: string; id: string }) {
  const { client } = useSession();
  const router = useRouter();
  const [server, setServer] = React.useState<ImmichServer | null>(null);
  const [libraries, setLibraries] = React.useState<PhotosLibrary[]>([]);
  const [members, setMembers] = React.useState<PublicMember[]>([]);
  const [me, setMe] = React.useState<string | null>(null);
  const [sessions, setSessions] = React.useState<ImmichSession[] | null>(null);
  const [form, setForm] = React.useState<ServerForm | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<"delete" | "save" | null>(null);
  const list = `/orgs/${slug}/immich`;

  const load = React.useCallback(async () => {
    const [s, d] = await Promise.all([wrap(() => client.immichServers.get(orgId, id)), wrap(() => client.immichServers.sessions(orgId, id))]);
    if (!s.ok) return setError(immichErrorMessage(s.error.code, s.error.message));
    setServer(s.data);
    setForm(formOf(s.data));
    setSessions(d.ok ? d.data : []);
  }, [client, orgId, id]);

  React.useEffect(() => {
    void load();
    void wrap(() => client.photos.setup(orgId)).then((r) => r.ok && setLibraries(r.data.libraries));
    void wrap(async () => (await client.memberships.listMembers(orgId)).members).then((r) => r.ok && setMembers(r.data));
    void wrap(() => client.auth.getSession()).then((r) => r.ok && setMe(r.data.user.id));
  }, [client, load, orgId]);

  const act = async (work: () => Promise<ApiResult<unknown>>, said: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setDone(null);
    const r = await work();
    setBusy(false);
    if (r.ok) setDone(said);
    else setError(immichErrorMessage(r.error.code, r.error.message));
    await load();
    return r.ok;
  };

  const passwords = React.useMemo(
    () => ({
      list: () => wrap(async () => (await client.immichServers.appPasswords(orgId, id)).map((p) => ({ id: p.id, label: p.label, detail: p.lastUsedAt ? `last used ${day(p.lastUsedAt)}` : "not used yet" }))),
      create: (name: string) =>
        wrap(async () => {
          const p = await client.immichServers.createAppPassword(orgId, id, name || "Immich app");
          return { note: `Sign in to the app with ${p.email} and this password.`, secret: p.password };
        }),
      remove: (x: string) => wrap(() => client.immichServers.deleteAppPassword(orgId, id, x)),
    }),
    [client, orgId, id],
  );
  const keys = React.useMemo(
    () => ({
      list: () => wrap(async () => (await client.immichServers.apiKeys(orgId, id)).map((k) => ({ id: k.id, label: k.name, detail: `made ${day(k.createdAt)}` }))),
      create: (name: string) => wrap(async () => ({ note: "This key can do everything you can on this server.", secret: (await client.immichServers.createApiKey(orgId, id, { ...(name ? { name } : {}) })).secret })),
      remove: (x: string) => wrap(() => client.immichServers.deleteApiKey(orgId, id, x)),
    }),
    [client, orgId, id],
  );

  if (!server || !form) {
    return (
      <div className="space-y-4">
        {error ? <Notice error={error} /> : <Skeleton className="h-48 w-full" />}
        <Link className="text-sm underline" href={list}>
          All Immich servers
        </Link>
      </div>
    );
  }

  const active = server.state === "active";
  // A manager may look after a server without being one of its people.
  const mayUse = server.canSignIn;
  const save = () => act(() => wrap(() => client.immichServers.update(orgId, id, formPatch(server, form))), "Saved.");
  const out = leftOut(server, form);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 break-words text-2xl font-semibold tracking-tight">
            {server.name} <Badge variant={active ? "success" : "secondary"}>{active ? "Active" : "Paused"}</Badge>
          </h1>
          <p className="text-sm text-muted-foreground">{serverSummary(server)}</p>
        </div>
        {server.canManage &&
          (active ? (
            <Button variant="outline" disabled={busy} onClick={() => void act(() => wrap(() => client.immichServers.pause(orgId, id)), "Paused. The app says this server is offline until you resume it.")}>
              Pause
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void act(() => wrap(() => client.immichServers.resume(orgId, id)), "Resumed. Devices are signed in as before.")}>
              Resume
            </Button>
          ))}
      </div>
      <Notice error={error} done={done} />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <ImmichConnectCard server={server} />
          {mayUse && (
            <ImmichSecretsCard
              title="Your app passwords"
              description="PixelRoll signs you in with an emailed code, so the app needs a password of its own. Make one for each phone."
              placeholder="My phone"
              createLabel="Create app password"
              empty="None yet."
              {...passwords}
            />
          )}
          <Card>
            <CardHeader>
              <CardTitle>{server.canManage ? "Signed-in devices" : "Your devices"}</CardTitle>
              <CardDescription>A device you sign out has to sign in again.</CardDescription>
            </CardHeader>
            <CardContent>
              {sessions === null ? (
                <Skeleton className="h-6 w-40" />
              ) : sessions.length === 0 ? (
                <p className="text-sm text-muted-foreground">None yet.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {sessions.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-4 py-1.5">
                      <span className="min-w-0 break-words">
                        {deviceLabel(d)}
                        <span className="block text-muted-foreground">
                          {server.canManage && d.email ? `${d.email} · ` : ""}last seen {new Date(d.lastSeenAt).toLocaleString()}
                        </span>
                      </span>
                      <Button variant="ghost" size="sm" disabled={busy} aria-label={`Sign out ${deviceLabel(d)}`} onClick={() => void act(() => wrap(() => client.immichServers.revokeSession(orgId, id, d.id)), "Signed out.")}>
                        Sign out
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {server.canManage && (
            <Card>
              <CardHeader>
                <CardTitle>Libraries and people</CardTitle>
                <CardDescription>Changes apply at once. Its address stays the same.</CardDescription>
              </CardHeader>
              <CardContent>
                <ImmichServerForm
                  value={form}
                  onChange={setForm}
                  libraries={libraries}
                  others={server.libraryIds.filter((l) => !libraries.some((x) => x.id === l))}
                  people={peopleChoices(members, server.members, me)}
                  busy={busy}
                  unchanged={Object.keys(formPatch(server, form)).length === 0}
                  submitLabel="Save"
                  onSubmit={() => (out > 0 ? setAsking("save") : void save())}
                />
              </CardContent>
            </Card>
          )}
          {server.canManage && (server.customHostnames || server.customHostname) && (
            <ImmichHostnameCard
              hostname={server.customHostname ?? null}
              busy={busy}
              onAdd={(name) => void act(() => wrap(() => client.immichServers.setHostname(orgId, id, name)), "Added. Now make the records below.")}
              onCheck={() => void act(() => wrap(() => client.immichServers.hostname(orgId, id)), "Checked.")}
              onRemove={() => void act(() => wrap(() => client.immichServers.removeHostname(orgId, id)), "Removed.")}
            />
          )}
          {mayUse && (
            <ImmichSecretsCard title="Your API keys" description="For Immich’s command line and other tools that work with an Immich server." placeholder="immich-go" createLabel="Create API key" empty="None yet." {...keys} />
          )}
          {server.canManage && (
            <Card>
              <CardHeader>
                <CardTitle>Delete this server</CardTitle>
                <CardDescription>Its address stops working and every device is signed out. No photo, album or library is deleted.</CardDescription>
              </CardHeader>
              <CardContent>
                <Button variant="destructive" disabled={busy} onClick={() => setAsking("delete")}>
                  Delete server
                </Button>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={asking === "save"}
        onOpenChange={(open) => setAsking(open ? "save" : null)}
        title={out === 1 ? "Sign one person out?" : `Sign ${out} people out?`}
        description="They can no longer use this server, and their app passwords and API keys for it end. Their photos stay."
        confirmLabel="Save and sign out"
        onConfirm={async () => void (await save())}
      />
      <ConfirmDialog
        open={asking === "delete"}
        onOpenChange={(open) => setAsking(open ? "delete" : null)}
        title="Delete this Immich server?"
        description="Every device on it is signed out, and its address stops working. Your photos, albums and libraries are not touched."
        resourceName={server.name}
        confirmLabel="Delete server"
        onConfirm={async () => {
          const r = await wrap(() => client.immichServers.remove(orgId, id));
          if (r.ok) router.push(list);
          else setError(immichErrorMessage(r.error.code, r.error.message));
        }}
      />
    </div>
  );
}
