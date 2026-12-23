"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronRight, Cloud, HardDrive, House, Search, Server, type LucideIcon } from "lucide-react";
import type { StorageConnection } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ChoiceCards, Field, LoadError, Notice, PageHeader } from "@/components/photos/page-parts";
import { askedFields, defaultRole, emptyKeys, keysCredentials, readConnectReturn, type KeysForm } from "@/components/photos/photos";
import { canManage } from "@/components/photos/problems";
import { FolderChoice } from "@/components/photos/folder-choice";
import { readFolder } from "@/components/photos/agents";
import { RoleChoice } from "@/components/photos/role-choice";
import { useAddConnection } from "@/components/photos/same-place-dialog";
import { useAgents, useConnections, useProviders, useStorageAction } from "@/components/photos/storage-data";
import { canChoose, OPTION_GROUPS, fileLimit, findOptions, storageOptions, type StorageOption } from "@/components/photos/storage";
import { useSession } from "@/lib/session";

type Role = StorageConnection["role"];

export default function AddStoragePage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const params = useSearchParams();
  const providers = useProviders(orgId);
  const connections = useConnections(orgId);
  const here = `/orgs/${slug}/storage/new`;
  // Back from a provider's sign-in. The address is cleaned, so that going back does not finish it twice.
  const [back, setBack] = React.useState<ReturnType<typeof readConnectReturn>>(null);
  React.useEffect(() => {
    const r = readConnectReturn(window.location.search);
    if (!r) return;
    setBack(r);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const options = React.useMemo(() => storageOptions(providers.data ?? []), [providers.data]);
  const wanted = params?.get("with");
  const chosen = options.find((o) => o.id === wanted) ?? null;
  const finishing = back && "ref" in back ? options.find((o) => o.provider.id === back.provider) : undefined;

  if (!manage) {
    return (
      <div className="space-y-6">
        <PageHeader title="Add storage" />
        <Notice tone="warning">Only owners and admins of this workspace can add storage. Ask one of them.</Notice>
      </div>
    );
  }
  const failed = providers.error ?? connections.error;
  if (failed && (!providers.data || !connections.data)) {
    return (
      <div className="space-y-6">
        <PageHeader title="Add storage" />
        <LoadError what="the services" error={failed} onRetry={() => (providers.reload(), connections.reload())} />
      </div>
    );
  }
  if (!providers.data || !connections.data) {
    return (
      <div className="space-y-6">
        <PageHeader title="Add storage" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  const role = defaultRole(connections.data);
  if (finishing && back && "ref" in back) return <Finish orgId={orgId} slug={slug} option={finishing} integrationRef={back.ref} role={role} />;
  if (chosen) {
    return (
      <div className="max-w-2xl space-y-6">
        <Link className="inline-flex items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={here}>
          <ArrowLeft className="h-4 w-4" aria-hidden /> All services
        </Link>
        <PageHeader title={chosen.group === "home" ? "Connect a folder at home" : `Connect ${chosen.name}`} description={chosen.provider.connect === "keys" ? undefined : chosen.provider.notes} />
        {chosen.provider.connect === "oauth" ? <SignIn key={chosen.id} orgId={orgId} slug={slug} option={chosen} options={options} /> : chosen.provider.connect === "agent" ? <AtHome orgId={orgId} slug={slug} option={chosen} role={role} /> : <Keys key={chosen.id} orgId={orgId} slug={slug} option={chosen} role={role} />}
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Add storage" />
      {back && "error" in back && <Notice tone="error">{back.error}</Notice>}
      <Picker options={options} here={here} />
    </div>
  );
}

const GROUP_ICON: Record<StorageOption["group"], LucideIcon> = { drive: Cloud, cloud: HardDrive, own: Server, home: House };

function Picker({ options, here }: { options: StorageOption[]; here: string }) {
  const [typed, setTyped] = React.useState("");
  const found = findOptions(options, typed);
  const later = found.filter((o) => !canChoose(o));
  return (
    <div className="space-y-8">
      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" aria-label="Find a service" placeholder="Find a service" className="pl-9" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </div>
      <p className="sr-only" role="status">
        {typed ? `${found.length} found` : ""}
      </p>
      {found.length === 0 && <p className="text-sm text-muted-foreground">Not found. Try “Another S3-compatible service” or “Another WebDAV server”.</p>}
      {(Object.keys(OPTION_GROUPS) as StorageOption["group"][]).map((g) => {
        const some = found.filter((o) => o.group === g && canChoose(o));
        if (some.length === 0) return null;
        const Icon = GROUP_ICON[g];
        return (
          <section key={g} aria-labelledby={`group-${g}`} className="space-y-3">
            <div>
              <h2 id={`group-${g}`} className="font-semibold">
                {OPTION_GROUPS[g].title}
              </h2>
              {OPTION_GROUPS[g].help && <p className="text-sm text-muted-foreground">{OPTION_GROUPS[g].help}</p>}
            </div>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {some.map((o) => (
                <li key={o.id}>
                  <Link href={`${here}?with=${encodeURIComponent(o.id)}`} className="flex min-h-12 items-center gap-3 rounded-md border bg-card px-4 py-3 text-sm font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1">{o.name}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {later.length > 0 && (
        <section aria-labelledby="group-later" className="space-y-3">
          <h2 id="group-later" className="font-semibold">
            Not available yet
          </h2>
          <ul className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2 lg:grid-cols-3">
            {later.map((o) => {
              const Icon = GROUP_ICON[o.group];
              return (
                <li key={o.id} className="flex min-h-12 items-center gap-3 rounded-md bg-muted px-4 py-3">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden />
                  {o.name}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/** A service that is signed in to. Its role is asked once it has said yes. */
function SignIn({ orgId, slug, option, options }: { orgId: string; slug: string; option: StorageOption; options: StorageOption[] }) {
  const { client } = useSession();
  const { busy, problem, run } = useStorageAction(orgId);
  const { provider } = option;
  const [access, setAccess] = React.useState((provider.access.find((a) => a.available !== false) ?? provider.access[0])?.id ?? "");
  const [leaving, setLeaving] = React.useState(false);
  // Said by the list of services, or else by the sign-in itself.
  const notSetUp = !canChoose(option) || problem?.code === "provider_not_configured";

  const go = async () => {
    const r = await run(() => client.photos.connectStorage(orgId, provider.id, { returnTo: `/orgs/${slug}/storage/new`, ...(access ? { access } : {}) }));
    if (!r.ok) return;
    setLeaving(true);
    window.location.assign(r.data.url);
  };

  if (notSetUp) {
    const works = options.filter((o) => ["s3-compatible.r2", "s3-compatible.b2", "webdav.nextcloud"].includes(o.id));
    return (
      <div className="space-y-4">
        <Notice tone="warning" live title={`${option.name} is not set up on this PixelRoll yet`}>
          Whoever runs this PixelRoll has to register it with {option.name} once. After that, everyone here can connect their own account. The{" "}
          <a className="underline underline-offset-4" href="https://github.com/marvelvarghese/pixelroll/tree/main/docs/self-host" target="_blank" rel="noreferrer">
            self-host guide
          </a>{" "}
          says how.
        </Notice>
        <div className="space-y-2">
          <h2 className="text-sm font-medium">These work without that</h2>
          <ul className="flex flex-wrap gap-2">
            {works.map((o) => (
              <li key={o.id}>
                <Button asChild variant="outline">
                  <Link href={`/orgs/${slug}/storage/new?with=${o.id}`}>{o.name}</Link>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }
  return (
    <Card>
      <CardContent className="space-y-5 p-6">
        {problem && <Notice tone="error">{problem.text}</Notice>}
        {provider.access.length > 1 ? (
          <ChoiceCards legend={`What may PixelRoll see in your ${option.name}?`} name="access" value={access} onChange={setAccess} choices={provider.access.map((a) => ({ value: a.id, label: a.label, help: a.available === false ? "Not available yet" : a.notes, disabled: a.available === false }))} />
        ) : (
          provider.access[0] && <p className="text-sm text-muted-foreground">{provider.access[0].notes}</p>
        )}
        {fileLimit(option) && <p className="text-sm">{fileLimit(option)}</p>}
        <Button loading={busy || leaving} onClick={() => void go()}>
          Sign in to {option.name}
        </Button>
      </CardContent>
    </Card>
  );
}

/** Signed in: what it is for, and its name. Nothing is stored there before this. */
function Finish({ orgId, slug, option, integrationRef, role: suggested }: { orgId: string; slug: string; option: StorageOption; integrationRef: string; role: Role }) {
  const router = useRouter();
  const action = useStorageAction(orgId);
  const { busy, problem } = action;
  const { add, dialog } = useAddConnection(orgId, action, (c) => router.replace(`/orgs/${slug}/storage/${c.id}`));
  const [role, setRole] = React.useState<Role>(suggested);
  const [label, setLabel] = React.useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await add({ provider: option.provider.id, integrationRef, role, ...(label.trim() ? { label: label.trim() } : {}) });
  };
  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title={`Finish connecting ${option.name}`} description={`${option.name} let PixelRoll in. One more question, and it is ready.`} />
      <Card>
        <CardContent className="p-6">
          <form className="space-y-5" onSubmit={(e) => void submit(e)}>
            {problem && (
              <Notice tone="error">
                {problem.text}{" "}
                {problem.code === "credential_in_use" && (
                  <Link className="underline underline-offset-4" href={`/orgs/${slug}/storage`}>
                    See your storage
                  </Link>
                )}
              </Notice>
            )}
            <RoleChoice first={suggested === "primary"} value={role} onChange={setRole} />
            <Field id="finish-label" label="Name">
              {(p) => <Input {...p} autoComplete="off" maxLength={80} placeholder={option.name} value={label} onChange={(e) => setLabel(e.target.value)} />}
            </Field>
            <Button type="submit" loading={busy}>
              Add {option.name}
            </Button>
          </form>
        </CardContent>
      </Card>
      {dialog}
    </div>
  );
}

/** A folder on a computer of theirs, which its agent offers. */
function AtHome({ orgId, slug, option, role: suggested }: { orgId: string; slug: string; option: StorageOption; role: Role }) {
  const router = useRouter();
  const agents = useAgents(orgId, 10_000);
  const action = useStorageAction(orgId);
  const { busy, problem } = action;
  const { add, dialog } = useAddConnection(orgId, action, (c) => router.replace(`/orgs/${slug}/storage/${c.id}`));
  const [folder, setFolder] = React.useState("");
  const [role, setRole] = React.useState<Role>(suggested);
  const [label, setLabel] = React.useState("");
  const some = agents.data?.some((a) => a.folders.length > 0) ?? false;
  const chosen = readFolder(folder);
  const at = agents.data?.find((a) => a.id === chosen?.agentId);
  const name = at?.name;
  const reads = at?.folders.find((f) => f.name === chosen?.folder)?.readOnly ?? false;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen) return;
    await add({ provider: option.provider.id, ...chosen, role, label: label.trim() || name || option.name });
  };

  return (
    <Card>
      <CardContent className="p-6">
        <form className="space-y-5" onSubmit={(e) => void submit(e)}>
          <FolderChoice agents={agents} slug={slug} value={folder} onChange={setFolder} />
          {some && (
            <>
              <RoleChoice first={suggested === "primary"} value={role} onChange={setRole} />
              <Field id="home-label" label="Name (optional)">
                {(p) => <Input {...p} autoComplete="off" maxLength={80} placeholder={name ?? option.name} value={label} onChange={(e) => setLabel(e.target.value)} />}
              </Field>
              {problem && <Notice tone="error">{problem.text}</Notice>}
              <Button type="submit" loading={busy} disabled={!chosen}>
                {busy ? "Trying it out" : "Connect this folder"}
              </Button>
              <p className="text-xs text-muted-foreground">{reads ? "Only read, never changed. Import brings its photos in." : "Uses its own folder there, named pixelroll."}</p>
            </>
          )}
        </form>
        {dialog}
      </CardContent>
    </Card>
  );
}

/** A service that is reached with keys or a password. */
function Keys({ orgId, slug, option, role: suggested }: { orgId: string; slug: string; option: StorageOption; role: Role }) {
  const router = useRouter();
  const action = useStorageAction(orgId);
  const { busy, problem } = action;
  const { add, dialog } = useAddConnection(orgId, action, (c) => router.replace(`/orgs/${slug}/storage/${c.id}`));
  const { provider } = option;
  const [form, setForm] = React.useState<KeysForm>(() => ({ ...emptyKeys(provider, suggested), preset: option.preset ?? "" }));
  const [wrong, setWrong] = React.useState<Record<string, string>>({});
  const box = React.useRef<HTMLFormElement>(null);
  const preset = provider.presets.find((p) => p.id === form.preset);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const made = keysCredentials(provider, form);
    if ("problems" in made) {
      setWrong(made.problems);
      // To the first field that needs something.
      requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
      return;
    }
    setWrong({});
    await add({ provider: provider.id, label: form.label.trim() || option.name, role: form.role, credentials: made.credentials });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Its address and key</CardTitle>
        <CardDescription>{preset?.notes || provider.notes}</CardDescription>
        {fileLimit(option) && <p className="text-sm">{fileLimit(option)}</p>}
      </CardHeader>
      <CardContent>
        <form ref={box} noValidate className="space-y-5" onSubmit={(e) => void submit(e)}>
          {preset?.variables.map((v) => (
            <Field key={v.key} id={`var-${v.key}`} label={v.label} error={wrong[`var:${v.key}`]}>
              {(p) => <Input {...p} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={v.placeholder} value={form.variables[v.key] ?? ""} onChange={(e) => setForm({ ...form, variables: { ...form.variables, [v.key]: e.target.value } })} />}
            </Field>
          ))}
          {askedFields(provider, form.preset).map((f) => (
            <Field key={f.key} id={`key-${f.key}`} label={f.required ? f.label : `${f.label} (optional)`} error={wrong[f.key]}>
              {(p) => (
                <Input
                  {...p}
                  type={f.secret && f.key !== "accessKeyId" ? "password" : "text"}
                  // Not a password for this site: browsers should neither fill nor keep it.
                  autoComplete={f.secret ? "new-password" : "off"}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={f.placeholder ?? ""}
                  value={form.values[f.key] ?? ""}
                  onChange={(e) => setForm({ ...form, values: { ...form.values, [f.key]: e.target.value } })}
                />
              )}
            </Field>
          ))}
          <Field id="keys-label" label="Name (optional)">
            {(p) => <Input {...p} autoComplete="off" maxLength={80} placeholder={option.name} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />}
          </Field>
          <RoleChoice first={suggested === "primary"} value={form.role} onChange={(role) => setForm({ ...form, role })} />
          {problem && <Notice tone="error">{problem.text}</Notice>}
          <Button type="submit" loading={busy}>
            {busy ? "Trying it out" : `Connect ${option.name}`}
          </Button>
          <p className="text-xs text-muted-foreground">PixelRoll writes a small test file, reads it and deletes it. The key is stored encrypted and never shown again.</p>
        </form>
      </CardContent>
      {dialog}
    </Card>
  );
}
