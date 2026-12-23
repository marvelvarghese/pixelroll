"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { PhotosLibrary, UpdateLibraryInput } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { SAME_NAME, sameNameEncrypted } from "@/components/photos/encryption";
import { EncryptionCard } from "@/components/photos/encryption-card";
import { LibraryDownload } from "@/components/photos/library-download";
import { LibraryPeopleCard } from "@/components/photos/library-people-card";
import { Field, LoadError, Notice, PageHeader } from "@/components/photos/page-parts";
import { HardLockDialog } from "@/components/photos/hard-lock-dialog";
import { hardLocks, ruleText } from "@/components/photos/policy";
import { usePolicyNames } from "@/components/photos/policy-names";
import { photosKeys, usePhotosQuery, usePolicies, useStorageAction, useTenant } from "@/components/photos/storage-data";
import { photosErrorMessage } from "@/components/photos/photos";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useQueryClient } from "@tanstack/react-query";

export default function LibraryPage() {
  const params = useParams<{ orgSlug: string; libraryId: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} id={params?.libraryId ?? ""} />}</OrgScope>;
}

/** In the policy choice: the workspace's own. */
const DEFAULT = "default";

function Inner({ orgId, slug, id }: { orgId: string; slug: string; id: string }) {
  const tenant = useTenant(orgId);
  const library = tenant.data?.libraries.find((l) => l.id === id);
  if (!library) {
    return (
      <div className="space-y-6">
        <PageHeader title="Library" />
        {tenant.error ? <LoadError what="this library" error={tenant.error} onRetry={tenant.reload} /> : tenant.loading ? <Skeleton className="h-64 rounded-xl" /> : <Notice tone="warning">This library is not there, or you are not in it.</Notice>}
      </div>
    );
  }
  return <Page orgId={orgId} slug={slug} library={library} />;
}

function Page({ orgId, slug, library }: { orgId: string; slug: string; library: PhotosLibrary }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const mine = library.role === "owner";
  const { busy, problem, setProblem, run } = useStorageAction(orgId);
  const policies = usePolicies(orgId);
  const tenant = useTenant(orgId);
  const names = usePolicyNames(orgId);
  /** The policy that was chosen, while its locks are asked about. */
  const [locking, setLocking] = React.useState<{ policyId: string | null; locks: ReturnType<typeof hardLocks> } | null>(null);
  const ai = usePhotosQuery(orgId, ["ai", library.id], () => client.photosAi.settings(orgId, library.id));
  const [name, setName] = React.useState(library.name);
  React.useEffect(() => setName(library.name), [library.name]);
  const fallback = policies.data?.find((p) => p.isDefault);
  const followed = library.policyId ? policies.data?.find((p) => p.id === library.policyId) : fallback;
  const change = async (patch: UpdateLibraryInput, done: string): Promise<string | null> => {
    const r = await run(() => client.photos.updateLibrary(orgId, library.id, patch), done);
    if (!r.ok) return r.error.code;
    await qc.invalidateQueries({ queryKey: photosKeys.tenant(orgId) });
    return null;
  };
  /** The server says when a policy brings a lock nobody can take off: then the person is asked, and it is sent again with their yes. */
  const follow = async (policyId: string | null, accepted = false, again = false) => {
    const code = await change({ policyId, ...(accepted ? { acceptCompliance: true } : {}) }, "Saved. Its photos are looked at again.");
    if (code !== "confirmation_required" || accepted || again) return;
    const now = await wrap(() => client.storagePlacement.policies(orgId));
    if (!now.ok) return setProblem({ code: now.error.code, text: photosErrorMessage(now.error.code, "The policies could not be read. Try again in a moment.") });
    setProblem(null);
    const locks = hardLocks(now.data.find((p) => (policyId ? p.id === policyId : p.isDefault))?.rules ?? []);
    // Gone meanwhile: there is nothing to say yes to.
    if (locks.length === 0) return follow(policyId, false, true);
    setLocking({ policyId, locks });
  };
  const uses = ai.data?.optedIn ? Object.values(ai.data.routes).filter((r) => r && r.length > 0).length : 0;

  return (
    <div className="space-y-6">
      <PageHeader title={library.name} description={mine ? "Your library. Only you and the people you let in see its photos." : "Somebody let you into this library. Only its owner changes these settings."}>
        <Button asChild variant="outline">
          <Link href={`/orgs/${slug}/photos?library=${library.id}`}>See its photos</Link>
        </Button>
      </PageHeader>
      {problem && <Notice tone="error">{problem.text}</Notice>}
      <HardLockDialog orgId={orgId} locks={locking?.locks ?? null} onClose={() => setLocking(null)} onConfirm={() => (locking ? follow(locking.policyId, true) : undefined)} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          {mine && (
            <Card>
              <CardContent className="p-6">
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (sameNameEncrypted(tenant.data?.libraries, name, library)) return setProblem({ code: "", text: SAME_NAME });
                    if (name.trim() && name.trim() !== library.name) void change({ name: name.trim() }, "Saved.");
                  }}
                >
                  <Field id="library-name" label="Name" error={name.trim() ? undefined : "Enter a name."}>
                    {(p) => <Input {...p} autoComplete="off" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />}
                  </Field>
                  <Button type="submit" disabled={busy || !name.trim() || name.trim() === library.name}>
                    Save
                  </Button>
                </form>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Where its photos are stored</CardTitle>
              <CardDescription>Changing it moves nothing at once: missing copies are made, and copies no longer asked for stay until storage is rebalanced.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {policies.error && !policies.data ? (
                <LoadError what="the policies" error={policies.error} onRetry={policies.reload} />
              ) : !policies.data ? (
                <Skeleton className="h-16" />
              ) : (
                <>
                  {mine ? (
                    <Field id="library-policy" label="Policy">
                      {(p) => (
                        <Select value={library.policyId ?? DEFAULT} disabled={busy} onValueChange={(v) => void follow(v === DEFAULT ? null : v)}>
                          <SelectTrigger {...p}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={DEFAULT}>{fallback ? `As the workspace: ${fallback.name}` : "None: by what each connection is used for"}</SelectItem>
                            {policies.data!.map((x) => (
                              <SelectItem key={x.id} value={x.id}>
                                {x.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </Field>
                  ) : (
                    <p className="text-sm font-medium">{followed?.name ?? "By what each connection is used for"}</p>
                  )}
                  {followed ? (
                    <ol className="space-y-1 text-sm text-muted-foreground">
                      {followed.rules.map((r, i) => (
                        <li key={i} className="break-words">
                          {ruleText(r, names)}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="text-sm text-muted-foreground">One copy on a primary connection, and one on each backup.</p>
                  )}
                  <Link className="inline-block rounded text-sm underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`/orgs/${slug}/storage/policies${followed ? `/${followed.id}` : ""}`}>
                    {followed ? "See this policy" : "See the policies"}
                  </Link>
                </>
              )}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-6">
          <LibraryPeopleCard orgId={orgId} library={library} />
          <EncryptionCard orgId={orgId} library={library} />
          {mine && <LibraryDownload orgId={orgId} library={library} />}
          {!library.encryption && <Card>
            <CardHeader>
              <CardTitle>AI</CardTitle>
              <CardDescription>Off until the library’s owner turns it on. Locked photos are never sent to a model.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {ai.error && !ai.data ? (
                <p className="text-muted-foreground">Could not be loaded.</p>
              ) : !ai.data ? (
                <Skeleton className="h-6" />
              ) : (
                <p className="font-medium">{uses ? `On for ${uses} ${uses === 1 ? "task" : "tasks"}` : "Off"}</p>
              )}
              <Link className="inline-block rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`/orgs/${slug}/ai`}>
                {mine ? "Choose what it is used for" : "See the AI page"}
              </Link>
            </CardContent>
          </Card>}
        </div>
      </div>
    </div>
  );
}
