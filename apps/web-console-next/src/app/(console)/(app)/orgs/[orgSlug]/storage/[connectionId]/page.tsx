"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { StorageConnection, StorageConnectionDetail } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { CameraFoldersCard } from "@/components/photos/camera-folders-card";
import { ConnectionEmptyCard } from "@/components/photos/connection-empty-card";
import { ConnectionSettingsCard } from "@/components/photos/connection-settings-card";
import { ConnectionTrashCard } from "@/components/photos/connection-trash-card";
import { useMovedLocks } from "@/components/photos/hard-lock-dialog";
import { LoadError, Meter, Notice, PageHeader } from "@/components/photos/page-parts";
import { PROVIDER_NAMES, ROLE_LABEL, checksOf, connectionStatus, probeSummary, readConnectReturn, spaceOf } from "@/components/photos/photos";
import { canManage } from "@/components/photos/problems";
import { AnotherPlace, silentOne } from "@/components/photos/same-place-dialog";
import { ReconnectCard } from "@/components/photos/reconnect-card";
import { photosKeys, useConnections, usePhotosQuery, useProviders, useStorageAction } from "@/components/photos/storage-data";
import { plural, removedText, removeText } from "@/components/photos/storage";
import { useSession } from "@/lib/session";

export default function ConnectionPage() {
  const params = useParams<{ orgSlug: string; connectionId: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} id={params?.connectionId ?? ""} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, id, manage }: { orgId: string; slug: string; id: string; manage: boolean }) {
  const { client } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const list = `/orgs/${slug}/storage`;
  const { busy, problem, setProblem, run } = useStorageAction(orgId);
  const movedLocks = useMovedLocks(orgId);
  const con = usePhotosQuery(orgId, ["storage", "connection", id], () => client.photos.connection(orgId, id), { poll: (c) => (c?.drain && c.drain.left > 0 ? 3000 : false) });
  const probes = usePhotosQuery(orgId, ["storage", "probes", id], () => client.photos.connectionProbes(orgId, id));
  const all = useConnections(orgId);
  const providers = useProviders(orgId);
  const [unsure, setUnsure] = React.useState<{ choice: { agentId: string; folder: string }; name: string } | null>(null);
  const [asking, setAsking] = React.useState<"drain" | "remove" | null>(null);
  const [checked, setChecked] = React.useState<{ ok: boolean; text: string } | null>(null);
  const finishing = React.useRef(false);

  // Back from the provider's sign-in, with the new credential's ref.
  React.useEffect(() => {
    if (finishing.current) return;
    const back = readConnectReturn(window.location.search);
    if (!back) return;
    finishing.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    if ("error" in back) setProblem({ code: "", text: back.error });
    else void run(() => client.photos.reconnect(orgId, id, { integrationRef: back.ref }), (c) => `${c.label} is connected again.`);
  }, [client, id, orgId, run, setProblem]);

  const c = con.data;
  if (!c) {
    return (
      <div className="space-y-4">
        {con.error ? <LoadError what="this connection" error={con.error} onRetry={con.reload} /> : <Loading />}
        {con.error && (
          <Link className="text-sm underline underline-offset-4" href={list}>
            All storage
          </Link>
        )}
      </div>
    );
  }

  const manifest = providers.data?.find((m) => m.id === c.provider) ?? null;
  const lost = c.breaker !== "closed" && c.breakerReason === "auth";
  const change = (patch: Parameters<typeof client.photos.updateConnection>[2], done: string) => run(() => client.photos.updateConnection(orgId, id, patch), done);

  const check = async () => {
    setChecked(null);
    const r = await run(() => client.photos.probeConnection(orgId, id));
    if (r.ok) setChecked({ ok: r.data.ok, text: probeSummary(r.data) });
  };
  const signIn = async () => {
    const r = await run(() => client.photos.connectStorage(orgId, c.provider, { returnTo: `${list}/${id}`, reconnect: true, ...(c.access ? { access: c.access } : {}) }));
    if (r.ok) window.location.assign(r.data.url);
  };
  const remove = async () => {
    const r = await run(() => client.photos.removeConnection(orgId, id), (gone) => removedText(c.label, gone.filesLeft));
    if (!r.ok) return;
    router.push(list);
    qc.removeQueries({ queryKey: [...photosKeys.storage(orgId), "connection", id] });
  };

  /** To a folder at home. Where another one does not answer, only a person can say that this is another place. */
  const toFolder = async (choice: { agentId: string; folder: string; separate?: boolean }): Promise<boolean> => {
    setChecked(null);
    const r = await run(() => client.photos.reconnect(orgId, id, choice), (x) => `${x.label} is connected again.`);
    if (!r.ok && r.error.code === "place_unknown") setUnsure({ choice, name: silentOne(r.error.message) });
    return r.ok;
  };

  const reconnect = manage && manifest && (
    <ReconnectCard
      connection={c}
      manifest={manifest}
      busy={busy}
      orgId={orgId}
      slug={slug}
      onSignIn={() => void signIn()}
      onFolder={toFolder}
      onKeys={async (credentials) => (await run(() => client.photos.reconnect(orgId, id, { credentials }), (x) => `${x.label} is connected again.`)).ok}
    />
  );

  return (
    <div className="space-y-6">
      <PageHeader title={c.label} description={[PROVIDER_NAMES[c.provider] ?? c.provider, c.account, ROLE_LABEL[c.role]].filter(Boolean).join(" · ")}>
        {manage && (
          <>
            <Button asChild variant="outline">
              <Link href={`${list}/${id}/files`}>Browse files</Link>
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void check()}>
              Check now
            </Button>
            {c.state === "active" && (
              <Button variant="outline" disabled={busy} onClick={() => void change({ state: "paused" }, `${c.label} is paused. Photos already on it can still be opened.`)}>
                Pause
              </Button>
            )}
            {c.state === "paused" && (
              <Button disabled={busy} onClick={() => void change({ state: "active" }, `${c.label} is in use again.`)}>
                Resume
              </Button>
            )}
          </>
        )}
      </PageHeader>

      {problem && <Notice tone="error">{problem.code === "not_drained" && problem.details?.copies === 0 ? "Files were still being written here a moment ago. Try again in a minute." : problem.text}</Notice>}
      {checked && !problem && <Notice tone={checked.ok ? "success" : "error"}>{checked.text}</Notice>}
      {con.error && <LoadError what="this connection" error={con.error} onRetry={con.reload} stale />}
      {lost && !problem && (
        <Notice tone="error" live={false} title={c.agentId ? `The agent for ${c.label} was revoked` : `${c.label} no longer lets PixelRoll in`}>
          {manage ? "Reconnect it below. Until then its photos are read from your other connections." : "An owner or admin has to reconnect it. Until then its photos are read from the other connections."}
        </Notice>
      )}
      {c.agentId && !lost && c.breaker !== "closed" && (
        <Notice tone="warning" title="That computer is not connected">
          It may be off or asleep. Its copies wait for it, and photos with another copy still open. If it stays away for a week, PixelRoll makes copies elsewhere.
        </Notice>
      )}
      {c.state === "paused" && <Notice>It is paused: nothing new is stored here. Photos already on it can still be opened.</Notice>}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {lost && reconnect}
          <HealthCard c={c} probes={probes} />
          {manage && (
            <ConnectionEmptyCard
              connection={c}
              all={all.data ?? []}
              busy={busy}
              onDrain={() => setAsking("drain")}
              onKeep={() => void change({ state: "active" }, `${c.label} is in use again.`)}
              onRemove={() => setAsking("remove")}
            />
          )}
          <ConnectionTrashCard
            connection={c}
            manage={manage}
            busy={busy}
            onDays={async (trashDays) => void (await change({ trashDays }, "Saved."))}
            onEmpty={async () => void (await run(() => client.photos.emptyConnectionTrash(orgId, id), "The trash is being emptied."))}
          />
        </div>
        <div className="space-y-6">
          {manage && <ConnectionSettingsCard connection={c} busy={busy} onSave={async (patch) => void (await change(patch, "Saved."))} />}
          {!lost && reconnect}
          {manage && c.access !== "app" && <CameraFoldersCard orgId={orgId} connection={c} />}
        </div>
      </div>

      <AnotherPlace name={unsure?.name ?? null} onClose={() => setUnsure(null)} onConfirm={async () => void (await toFolder({ ...unsure!.choice, separate: true }))} />
      <ConfirmDialog
        open={asking === "drain"}
        onOpenChange={(open) => setAsking(open ? "drain" : null)}
        title="Empty this connection?"
        description={`${plural(c.copies, "file")} of your photos move to your other storage, which needs room for them. Each is checked there before the file here is deleted. You can stop at any time.`}
        resourceName={c.label}
        confirmLabel="Empty it"
        onConfirm={async () => void (await run(() => client.photos.drainConnection(orgId, id), `${c.label} is being emptied.`))}
      >
        {movedLocks({ connection: id })}
      </ConfirmDialog>
      <ConfirmDialog open={asking === "remove"} onOpenChange={(open) => setAsking(open ? "remove" : null)} title="Remove this connection?" description={removeText(c)} resourceName={c.label} confirmLabel="Remove" onConfirm={remove} />
    </div>
  );
}

function HealthCard({ c, probes }: { c: StorageConnectionDetail; probes: { data: Parameters<typeof checksOf>[0] | null; loading: boolean; error: { code: string; message: string } | null; reload: () => void } }) {
  const status = connectionStatus(c as StorageConnection);
  const space = spaceOf(c);
  const checks = checksOf(probes.data ?? []);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Health <Badge variant={status.tone}>{status.label}</Badge>
        </CardTitle>
        <CardDescription>PixelRoll checks it every six hours{c.checkedAt ? `. Last time: ${new Date(c.checkedAt).toLocaleString()}` : ""}.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="space-y-4 text-sm">
          <div className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5">
            <dt>Space</dt>
            <dd className="font-medium">{space.text}</dd>
            {(space.share !== null || c.nearlyFull) && (
              <dd className="col-span-2 space-y-1.5">
                {space.share !== null && <Meter share={space.share} label="Space used" />}
                {c.nearlyFull && <p className="text-warning-text">Nearly full. New photos go to your other storage while it has room.</p>}
              </dd>
            )}
          </div>
          <div className="flex justify-between gap-4">
            <dt>Files of your photos on it, with thumbnails</dt>
            <dd className="font-medium tabular-nums">{c.copies.toLocaleString("en-US")}</dd>
          </div>
        </dl>
        <div>
          <h3 className="text-sm font-medium">Recent checks</h3>
          {probes.error && !probes.data ? (
            <p className="mt-1 text-sm text-muted-foreground">
              They could not be loaded.{" "}
              <button type="button" className="rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={probes.reload}>
                Try again
              </button>
            </p>
          ) : probes.loading ? (
            <Skeleton className="mt-2 h-16" />
          ) : checks.length === 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">None yet.</p>
          ) : (
            <ul className="mt-1 divide-y text-sm">
              {checks.slice(0, 6).map((x) => (
                <li key={x.at} className="flex flex-wrap justify-between gap-x-4 py-2">
                  <span className={x.ok ? "" : "font-medium text-destructive-text"}>{x.text}</span>
                  <time className="text-muted-foreground" dateTime={x.at}>
                    {new Date(x.at).toLocaleString()}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Loading() {
  return (
    <div className="space-y-6" aria-hidden>
      <Skeleton className="h-8 w-56" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    </div>
  );
}
