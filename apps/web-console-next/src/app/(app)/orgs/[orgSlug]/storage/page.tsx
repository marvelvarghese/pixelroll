"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Activity, ChevronRight, HardDrive, Cloud } from "lucide-react";
import type { StorageConnection, StorageHealth, StorageProviderManifest } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { KeysFormCard } from "@/components/photos/keys-form-card";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import {
  EMPTY_S3,
  PROVIDER_NAMES,
  ROLE_HELP,
  ROLE_LABEL,
  connectionStatus,
  defaultRole,
  fillPreset,
  photosErrorMessage,
  presetProblems,
  probeSummary,
  readConnectReturn,
  s3Problems,
  spaceOf,
  type S3Form,
} from "@/components/photos/photos";

export default function StoragePage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const [conns, setConns] = React.useState<StorageConnection[] | null>(null);
  const [health, setHealth] = React.useState<StorageHealth | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [form, setForm] = React.useState<S3Form>(EMPTY_S3);
  const [providers, setProviders] = React.useState<StorageProviderManifest[]>([]);
  const [access, setAccess] = React.useState<Record<string, string>>({});
  const presets = providers.find((p) => p.id === "s3-compatible")?.presets ?? [];
  const [checking, setChecking] = React.useState<string | null>(null);
  const preset = presets.find((p) => p.id === form.preset);
  const finishing = React.useRef(false);

  const load = React.useCallback(async () => {
    const setup = await wrap(() => client.photos.setup(orgId));
    if (!setup.ok) return setError(setup.error.message);
    const [c, h, m] = await Promise.all([
      wrap(() => client.photos.connections(orgId)),
      wrap(() => client.photos.storageHealth(orgId)),
      wrap(() => client.photos.providers(orgId)),
    ]);
    if (m.ok) setProviders(m.data);
    if (c.ok) {
      setConns(c.data);
      setForm((f) => ({ ...f, role: defaultRole(c.data) }));
    } else setError(c.error.message);
    if (h.ok) setHealth(h.data);
  }, [client, orgId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  // Returning from a provider's sign-in: finish the connection with the granted ref.
  React.useEffect(() => {
    if (finishing.current || typeof window === "undefined") return;
    const back = readConnectReturn(window.location.search);
    if (!back) return;
    finishing.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    if ("error" in back) {
      setError(back.error);
      return;
    }
    void (async () => {
      setBusy(true);
      const existing = await wrap(() => client.photos.connections(orgId));
      const role = existing.ok ? defaultRole(existing.data) : "backup";
      const r = await wrap(() => client.photos.addConnection(orgId, { provider: back.provider, integrationRef: back.ref, role }));
      setBusy(false);
      if (r.ok) setNotice(`${r.data.label} is connected.`);
      else setError(photosErrorMessage(r.error.code, r.error.message));
      await load();
    })();
  }, [client, orgId, load]);

  const addS3 = async (e: React.FormEvent) => {
    e.preventDefault();
    const { endpoint, region } = fillPreset(form, preset);
    const missing = presetProblems(form, preset);
    const problems = missing.length ? missing : s3Problems({ ...form, endpoint });
    if (problems.length) return setError(problems.join(" "));
    setBusy(true);
    setError(null);
    const r = await wrap(() =>
      client.photos.addConnection(orgId, {
        provider: "s3-compatible",
        label: form.label || preset?.label || "S3 bucket",
        role: form.role,
        credentials: { endpoint, bucket: form.bucket, region, accessKeyId: form.accessKeyId, secretAccessKey: form.secretAccessKey },
      }),
    );
    setBusy(false);
    if (!r.ok) return setError(photosErrorMessage(r.error.code, r.error.message));
    setForm({ ...EMPTY_S3, preset: form.preset, role: "backup" });
    setNotice(`${r.data.label} is connected as ${ROLE_LABEL[r.data.role].toLowerCase()}.`);
    await load();
  };

  const addKeys = async (provider: string, input: { label: string; role: StorageConnection["role"]; credentials: Record<string, string> }): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const r = await wrap(() => client.photos.addConnection(orgId, { provider, ...input }));
    setBusy(false);
    if (!r.ok) {
      setError(photosErrorMessage(r.error.code, r.error.message));
      return false;
    }
    setNotice(`${r.data.label} is connected as ${ROLE_LABEL[r.data.role].toLowerCase()}.`);
    await load();
    return true;
  };

  const signIn = async (provider: StorageProviderManifest) => {
    setBusy(true);
    setError(null);
    const level = access[provider.id];
    const r = await wrap(() => client.photos.connectStorage(orgId, provider.id, { returnTo: `/orgs/${slug}/storage`, ...(level ? { access: level } : {}) }));
    setBusy(false);
    if (r.ok) window.location.assign(r.data.url);
    else setError(photosErrorMessage(r.error.code, r.error.message));
  };

  const changeRole = async (c: StorageConnection, role: StorageConnection["role"]) => {
    const r = await wrap(() => client.photos.updateConnection(orgId, c.id, { role }));
    if (!r.ok) setError(photosErrorMessage(r.error.code, r.error.message));
    await load();
  };

  const check = async (c: StorageConnection) => {
    setChecking(c.id);
    setError(null);
    setNotice(null);
    const r = await wrap(() => client.photos.probeConnection(orgId, c.id));
    setChecking(null);
    if (!r.ok) setError(photosErrorMessage(r.error.code, r.error.message));
    else if (r.data.ok) setNotice(probeSummary(r.data));
    else setError(probeSummary(r.data));
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="text-2xl font-semibold tracking-tight">Storage</h1>
          <p className="text-sm text-muted-foreground">Your photos live on storage you connect. PixelRoll keeps a copy on each primary and backup connection.</p>
        </div>
        <Button asChild variant="outline">
          <Link href={`/orgs/${slug}/storage/transfers`}>Transfers</Link>
        </Button>
      </div>

      {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">{error}</div>}
      {notice && <div role="status" className="rounded-md border border-success/40 bg-success/10 px-4 py-3 text-sm">{notice}</div>}

      {health && !health.replicas && (
        <div role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          We could not check whether every photo has all its copies. Try again in a few minutes.
        </div>
      )}
      {health?.replicas && (health.replicas.underReplicated > 0 || health.replicas.lastCopy > 0 || health.replicas.lost > 0) && (
        <div role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          {health.replicas.lastCopy} photos are down to their last copy, {health.replicas.underReplicated} are missing a copy, and {health.replicas.lost} have no reachable copy.
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Connections</CardTitle>
          <CardDescription>
            {health?.lastScrub ? `Last check ${new Date(health.lastScrub.startedAt).toLocaleString()}: ${health.lastScrub.checked} copies checked, ${health.lastScrub.repaired} repaired.` : "Copies are checked every week."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {conns === null ? (
            <Skeleton className="h-24 w-full" />
          ) : conns.length === 0 ? (
            <EmptyState icon={HardDrive} title="No storage yet" description="Connect a bucket or Google Drive below. The first one becomes your library's primary copy." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Connection</TableHead>
                  <TableHead className="hidden sm:table-cell">Role</TableHead>
                  <TableHead className="hidden sm:table-cell">Used</TableHead>
                  <TableHead>Health</TableHead>
                  <TableHead className="hidden w-24 sm:table-cell" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {conns.map((c) => {
                  const status = connectionStatus(c);
                  return (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link className="font-medium hover:underline" href={`/orgs/${slug}/storage/${c.id}`}>
                        {c.label}
                      </Link>
                      <div className="text-xs text-muted-foreground">{[PROVIDER_NAMES[c.provider] ?? c.provider, c.account, c.access === "full" ? "reads everything" : null].filter(Boolean).join(" · ")}</div>
                      {/* On a phone, what the hidden columns say. */}
                      <div className="text-xs text-muted-foreground sm:hidden">
                        {ROLE_LABEL[c.role]} · {spaceOf(c).text}
                      </div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <Select value={c.role} onValueChange={(v) => void changeRole(c, v as StorageConnection["role"])}>
                        <SelectTrigger className="w-32" aria-label={`Role of ${c.label}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(["primary", "backup", "spare"] as const).map((r) => (
                            <SelectItem key={r} value={r}>
                              {ROLE_LABEL[r]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="hidden text-sm sm:table-cell">{spaceOf(c).text}</TableCell>
                    <TableCell>
                      <Badge variant={status.tone}>{status.label}</Badge>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap sm:table-cell">
                      <Button variant="ghost" size="icon" aria-label={`Check ${c.label}`} disabled={checking !== null} onClick={() => void check(c)}>
                        <Activity className={checking === c.id ? "h-4 w-4 animate-pulse" : "h-4 w-4"} />
                      </Button>
                      <Button asChild variant="ghost" size="icon">
                        <Link aria-label={`Manage ${c.label}`} href={`/orgs/${slug}/storage/${c.id}`}>
                          <ChevronRight className="h-4 w-4" />
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Add an S3-compatible bucket</CardTitle>
            <CardDescription>Cloudflare R2, Amazon S3, Backblaze B2, your own server and others. Use a key that can reach this one bucket only.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={(e) => void addS3(e)}>
              <div className="space-y-1">
                <Label htmlFor="s3-preset">Service</Label>
                <Select value={form.preset} onValueChange={(v) => setForm({ ...form, preset: v, variables: {}, endpoint: "" })}>
                  <SelectTrigger id="s3-preset">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {presets.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {preset && <p className="text-xs text-muted-foreground">{preset.notes}</p>}
              </div>
              {preset?.variables.map((v) => (
                <div key={v.key} className="space-y-1">
                  <Label htmlFor={`s3-var-${v.key}`}>{v.label}</Label>
                  <Input
                    id={`s3-var-${v.key}`}
                    autoComplete="off"
                    placeholder={v.placeholder}
                    value={form.variables[v.key] ?? ""}
                    onChange={(e) => setForm({ ...form, variables: { ...form.variables, [v.key]: e.target.value } })}
                  />
                </div>
              ))}
              {(
                [
                  ["label", "Name", preset?.label ?? "My bucket", "text"],
                  ["endpoint", "Endpoint", "https://s3.example.com", "url"],
                  ["bucket", "Bucket", "photos", "text"],
                  ["region", "Region", "auto", "text"],
                  ["accessKeyId", "Access key ID", "", "text"],
                  ["secretAccessKey", "Secret access key", "", "password"],
                ] as const
              )
                // A preset that knows its endpoint and region does not ask for them.
                .filter(([key]) => (key !== "endpoint" || !preset || preset.endpoint === null) && (key !== "region" || !preset || preset.id === "other"))
                .map(([key, label, placeholder, type]) => (
                <div key={key} className="space-y-1">
                  <Label htmlFor={`s3-${key}`}>{label}</Label>
                  <Input
                    id={`s3-${key}`}
                    type={type}
                    autoComplete="off"
                    placeholder={placeholder}
                    value={form[key]}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                  />
                </div>
              ))}
              <div className="space-y-1">
                <Label htmlFor="s3-role">Use as</Label>
                <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as S3Form["role"] })}>
                  <SelectTrigger id="s3-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["primary", "backup", "spare"] as const).map((r) => (
                      <SelectItem key={r} value={r}>
                        {ROLE_LABEL[r]}: {ROLE_HELP[r]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={busy}>
                {busy ? "Checking…" : "Connect bucket"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Connect a cloud drive</CardTitle>
            <CardDescription>You sign in at the provider; PixelRoll never sees your password. You can connect several accounts.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {providers
              .filter((p) => p.connect === "oauth")
              .map((p) => {
                const level = p.access.find((a) => a.id === access[p.id]) ?? p.access[0];
                return (
                  <div key={p.id} className="space-y-2">
                    {p.access.length > 1 && (
                      <>
                        <Label htmlFor={`access-${p.id}`}>What PixelRoll may see in {p.displayName}</Label>
                        <Select value={level?.id} onValueChange={(v) => setAccess({ ...access, [p.id]: v })}>
                          <SelectTrigger id={`access-${p.id}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {p.access.map((a) => (
                              <SelectItem key={a.id} value={a.id}>
                                {a.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </>
                    )}
                    {level && <p className="text-xs text-muted-foreground">{level.notes}</p>}
                    <Button variant="outline" disabled={busy} onClick={() => void signIn(p)}>
                      <Cloud className="mr-2 h-4 w-4" />
                      Connect {p.displayName}
                    </Button>
                  </div>
                );
              })}
          </CardContent>
        </Card>

        {providers
          .filter((p) => p.connect === "keys" && p.id !== "s3-compatible")
          .map((p) => (
            <KeysFormCard key={p.id} manifest={p} role={form.role} busy={busy} onProblems={setError} onSubmit={(input) => addKeys(p.id, input)} />
          ))}
      </div>
    </div>
  );
}
