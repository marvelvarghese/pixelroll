"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import type { ConnectionProbe, StorageConnectionDetail, StorageProviderManifest } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ConnectionSettingsCard } from "@/components/photos/connection-settings-card";
import { ReconnectCard } from "@/components/photos/reconnect-card";
import { PROVIDER_NAMES, checksOf, connectionStatus, photosErrorMessage, probeSummary, readConnectReturn, spaceOf } from "@/components/photos/photos";
import { wrap, type ApiResult } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function ConnectionPage() {
  const params = useParams<{ orgSlug: string; connectionId: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} id={params?.connectionId ?? ""} />}</OrgScope>;
}

function Inner({ orgId, slug, id }: { orgId: string; slug: string; id: string }) {
  const { client } = useSession();
  const router = useRouter();
  const [con, setCon] = React.useState<StorageConnectionDetail | null>(null);
  const [probes, setProbes] = React.useState<ConnectionProbe[]>([]);
  const [manifest, setManifest] = React.useState<StorageProviderManifest | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<"drain" | "remove" | null>(null);
  const finishing = React.useRef(false);
  const list = `/orgs/${slug}/storage`;

  const load = React.useCallback(async () => {
    const [c, p, m] = await Promise.all([wrap(() => client.photos.connection(orgId, id)), wrap(() => client.photos.connectionProbes(orgId, id)), wrap(() => client.photos.providers(orgId))]);
    if (!c.ok) return setError(photosErrorMessage(c.error.code, c.error.message));
    setCon(c.data);
    if (p.ok) setProbes(p.data);
    if (m.ok) setManifest(m.data.find((x) => x.id === c.data.provider) ?? null);
  }, [client, orgId, id]);

  /** One action at a time: what went wrong or what was done is said, and the page is read again. */
  const act = React.useCallback(
    async <T,>(work: () => Promise<ApiResult<T>>, done: string | ((d: T) => string | null)): Promise<boolean> => {
      setBusy(true);
      setError(null);
      setNotice(null);
      const r = await work();
      setBusy(false);
      if (r.ok) setNotice(typeof done === "string" ? done : done(r.data));
      else setError(photosErrorMessage(r.error.code, r.error.message));
      await load();
      return r.ok;
    },
    [load],
  );

  React.useEffect(() => {
    if (finishing.current) return;
    // Back from the provider's sign-in, with the new credential's ref.
    const back = readConnectReturn(window.location.search);
    if (!back) return void load();
    finishing.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    if ("error" in back) {
      setError(back.error);
      void load();
    } else void act(() => wrap(() => client.photos.reconnect(orgId, id, { integrationRef: back.ref })), (c) => `${c.label} is connected again.`);
  }, [act, client, id, load, orgId]);

  if (!con) {
    return (
      <div className="space-y-4">
        {error ? <Alert text={error} /> : <Skeleton className="h-48 w-full" />}
        <Link className="text-sm underline" href={list}>
          All storage
        </Link>
      </div>
    );
  }

  const status = connectionStatus(con);
  const space = spaceOf(con);
  const checks = checksOf(probes);
  const lost = con.breaker !== "closed" && con.breakerReason === "auth";

  const signIn = async () => {
    setBusy(true);
    setError(null);
    const r = await wrap(() => client.photos.connectStorage(orgId, con.provider, { returnTo: `${list}/${id}`, reconnect: true, ...(con.access ? { access: con.access } : {}) }));
    setBusy(false);
    if (r.ok) window.location.assign(r.data.url);
    else setError(photosErrorMessage(r.error.code, r.error.message));
  };

  const setState = (state: "active" | "paused", done: string) => act(() => wrap(() => client.photos.updateConnection(orgId, id, { state })), done);

  const reconnect = manifest && (
    <ReconnectCard
      connection={con}
      manifest={manifest}
      busy={busy}
      onSignIn={() => void signIn()}
      onKeys={(credentials) => act(() => wrap(() => client.photos.reconnect(orgId, id, { credentials })), (c) => `${c.label} is connected again.`)}
    />
  );

  const remove = async () => {
    const r = await wrap(() => client.photos.removeConnection(orgId, id));
    if (r.ok) router.push(list);
    else setError(photosErrorMessage(r.error.code, r.error.message));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold tracking-tight">{con.label}</h1>
          <p className="break-words text-sm text-muted-foreground">{[PROVIDER_NAMES[con.provider] ?? con.provider, con.account].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href={`${list}/${id}/files`}>Browse files</Link>
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void act(
                async () => {
                  const r = await wrap(() => client.photos.probeConnection(orgId, id));
                  // A check that ran and failed is bad news, not a success.
                  return r.ok && !r.data.ok ? { ok: false as const, status: 200, error: { code: "", message: probeSummary(r.data) } } : r;
                },
                (r) => probeSummary(r),
              )
            }
          >
            Check now
          </Button>
          {con.state === "active" && (
            <Button variant="outline" disabled={busy} onClick={() => void setState("paused", `${con.label} is paused. Photos already on it can still be opened.`)}>
              Pause
            </Button>
          )}
          {con.state === "paused" && (
            <Button disabled={busy} onClick={() => void setState("active", `${con.label} is in use again.`)}>
              Resume
            </Button>
          )}
        </div>
      </div>

      {error && <Alert text={error} />}
      {notice && (
        <div role="status" className="rounded-md border border-success/40 bg-success/10 px-4 py-3 text-sm">
          {notice}
        </div>
      )}
      {lost && !error && <Alert text={`${con.label} no longer accepts PixelRoll. Reconnect it below; until then its photos are read from your other connections.`} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {lost && reconnect}
          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                Health <Badge variant={status.tone}>{status.label}</Badge>
              </CardTitle>
              <CardDescription>PixelRoll checks this connection every six hours.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <div className="flex justify-between gap-4 text-sm">
                  <span>Space</span>
                  <span>{space.text}</span>
                </div>
                {space.share !== null && (
                  <div role="meter" aria-label="Space used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(space.share * 100)} className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className={space.share > 0.95 ? "h-full bg-destructive" : space.share > 0.8 ? "h-full bg-warning" : "h-full bg-primary"} style={{ width: `${space.share * 100}%` }} />
                  </div>
                )}
              </div>
              <div className="flex justify-between gap-4 text-sm">
                <span>Photo copies on it</span>
                <span>{con.copies.toLocaleString()}</span>
              </div>
              <div>
                <h3 className="text-sm font-medium">Recent checks</h3>
                {checks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">None yet.</p>
                ) : (
                  <ul className="mt-1 divide-y text-sm">
                    {checks.slice(0, 10).map((c) => (
                      <li key={c.at} className="flex flex-wrap justify-between gap-x-4 py-1.5">
                        <span className={c.ok ? "" : "font-medium text-destructive"}>{c.text}</span>
                        <time className="text-muted-foreground" dateTime={c.at}>
                          {new Date(c.at).toLocaleString()}
                        </time>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardContent>
          </Card>
          {!lost && reconnect}
        </div>

        <div className="space-y-6">
          <ConnectionSettingsCard connection={con} busy={busy} onProblems={setError} onSave={async (patch) => void (await act(() => wrap(() => client.photos.updateConnection(orgId, id, patch)), "Saved."))} />
          <Card>
            <CardHeader>
              <CardTitle>Stop using it</CardTitle>
              <CardDescription>
                {con.copies === 0
                  ? "It holds no photo copies, so it can be removed. Files on it are not deleted."
                  : con.state === "draining"
                    ? "New photos go elsewhere. It can be removed once it holds no copies; moving the ones it has is not available yet."
                    : "First stop new photos from going to it. It can be removed once it holds no copies."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {con.state === "draining" ? (
                <Button variant="outline" disabled={busy} onClick={() => void setState("active", `${con.label} takes new photos again.`)}>
                  Use it again
                </Button>
              ) : (
                con.copies > 0 && (
                  <Button variant="outline" disabled={busy} onClick={() => setAsking("drain")}>
                    Stop adding photos
                  </Button>
                )
              )}
              <Button variant="destructive" disabled={busy || con.copies > 0} onClick={() => setAsking("remove")}>
                Remove
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={asking === "drain"}
        onOpenChange={(open) => setAsking(open ? "drain" : null)}
        title="Stop adding photos here?"
        description="New photos go to your other connections. The copies already here stay and can still be opened."
        resourceName={con.label}
        confirmLabel="Stop adding photos"
        destructive={false}
        onConfirm={async () => void (await act(() => wrap(() => client.photos.drainConnection(orgId, id)), `${con.label} takes no new photos.`))}
      />
      <ConfirmDialog
        open={asking === "remove"}
        onOpenChange={(open) => setAsking(open ? "remove" : null)}
        title="Remove this connection?"
        description="PixelRoll forgets its credentials and stops using it. Files on it stay where they are."
        resourceName={con.label}
        confirmLabel="Remove"
        onConfirm={remove}
      />
    </div>
  );
}

function Alert({ text }: { text: string }) {
  return (
    <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
      {text}
    </div>
  );
}
