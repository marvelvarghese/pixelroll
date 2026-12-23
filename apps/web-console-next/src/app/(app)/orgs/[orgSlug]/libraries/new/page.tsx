"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { newLibraryKey, openWithRecoveryKey, type LibraryKey } from "@saas/sdk";
import type { LibraryEncryption, PhotosLibrary } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/ui/copy-button";
import { Input, Textarea } from "@/components/ui/input";
import { WhatIsKnown } from "@/components/photos/encryption-card";
import { ChoiceCards, Field, Notice, PageHeader } from "@/components/photos/page-parts";
import { photosErrorMessage } from "@/components/photos/photos";
import { saveBlob } from "@/components/photos/save-file";
import { offersEncryption, SAME_NAME, sameNameEncrypted, sayPlain } from "@/components/photos/encryption";
import { hardLocks, ruleText } from "@/components/photos/policy";
import { usePolicyNames } from "@/components/photos/policy-names";
import { photosKeys, usePolicies, useTenant } from "@/components/photos/storage-data";
import { encryptionProblem, usePassphrase } from "@/components/photos/unlock";
import { useVault } from "@/components/photos/vault";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-guard";

/** With these no library was made; after anything else it may have been. */
const REFUSED = new Set(["feature_off", "quota_exceeded", "validation_failed", "forbidden", "unauthenticated", "rate_limited", "not_found"]);

export default function NewLibraryPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <NewLibrary orgId={org.id} slug={slug} />}</OrgScope>;
}

type Kind = "plain" | "encrypted";
/** What was made for it, before the library itself is. */
interface Made {
  key: LibraryKey;
  recovery: string;
  kept: LibraryEncryption;
}

/**
 * Another library. An encrypted one is not made before the person was told what
 * is lost with the key, has the recovery key, and typed it back.
 */
function NewLibrary({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const vault = useVault();
  const passphrase = usePassphrase();
  const tenant = useTenant(orgId);
  const lasting = hardLocks(usePolicies(orgId).data?.find((p) => p.isDefault)?.rules ?? []);
  const names = usePolicyNames(orgId);
  // Off until the server says that this PixelRoll offers it; it refuses otherwise too.
  const offered = offersEncryption(tenant.data);
  const [name, setName] = React.useState("");
  const [noName, setNoName] = React.useState(false);
  const [kind, setKind] = React.useState<Kind>("plain");
  const [made, setMade] = React.useState<Made | null>(null);
  const [typed, setTyped] = React.useState("");
  const [wrong, setWrong] = React.useState<string | null>(null);
  // The key is not on the page while it is typed, or typing it would prove nothing.
  const [checking, setChecking] = React.useState(false);
  const [pasted, setPasted] = React.useState(false);
  const [understood, setUnderstood] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);
  useUnsavedChangesGuard(made !== null && !done);
  const list = `/orgs/${slug}/libraries`;

  // An answer was lost, so the library may be there: it is known by its key.
  const unsure = React.useRef(false);
  const create = async (more: { encryption: LibraryEncryption; recoveryKeySaved: true } | null): Promise<PhotosLibrary | null> => {
    setProblem(null);
    const look = async (): Promise<PhotosLibrary | null> => {
      const now = await wrap(() => client.photos.current(orgId));
      unsure.current = !now.ok;
      return (now.ok && now.data.libraries.find((l) => l.encryption?.keyId === more?.encryption.keyId)) || null;
    };
    const lost = () => (setProblem("PixelRoll could not be reached, so it is not known whether the library was made. Try again: if it was, you are taken to it."), null);
    if (more && unsure.current) {
      const there = await look();
      if (there) return there;
      if (unsure.current) return lost();
    }
    const r = await wrap(() => client.photos.createLibrary(orgId, { name: name.trim(), ...(more ?? {}) }));
    if (!r.ok && more && !REFUSED.has(r.error.code)) {
      const there = await look();
      if (there) return there;
      if (unsure.current) return lost();
    }
    if (!r.ok) {
      setProblem(r.error.code === "feature_off" ? "This PixelRoll does not offer encrypted libraries." : r.error.code === "quota_exceeded" ? "You have as many libraries as one person can have." : photosErrorMessage(r.error.code, "The library was not made. Try again in a moment."));
      return null;
    }
    return r.data;
  };
  const leave = async (library: PhotosLibrary) => {
    setDone(true);
    await qc.invalidateQueries({ queryKey: photosKeys.tenant(orgId) });
    router.push(`${list}/${library.id}`);
  };

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    setNoName(!name.trim());
    const secret = kind === "encrypted" ? passphrase.read() : "";
    if (!name.trim() || secret === null) return;
    if (sameNameEncrypted(tenant.data?.libraries, name, { encryption: kind === "encrypted" })) return setProblem(SAME_NAME);
    setProblem(null);
    setBusy(true);
    if (kind === "plain") {
      const library = await create(null);
      if (library) {
        sayPlain(library.id, library.name);
        await leave(library);
      }
    } else {
      try {
        const key = await newLibraryKey();
        setMade({ key, recovery: await key.recoveryKey(), kept: await key.wrap(secret) });
        passphrase.clear();
      } catch (err) {
        setProblem(encryptionProblem(err) ?? "This browser cannot encrypt. Try another one, over a secure connection.");
      }
    }
    setBusy(false);
  };

  const finish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!made) return;
    setWrong(null);
    try {
      await openWithRecoveryKey(typed, made.kept);
    } catch (err) {
      return setWrong(encryptionProblem(err) ?? "That is not this library’s recovery key.");
    }
    if (!understood) return;
    setBusy(true);
    const library = await create({ encryption: made.kept, recoveryKeySaved: true });
    if (library) {
      vault.open(library.id, made.key);
      await leave(library);
    }
    setBusy(false);
  };

  if (made) {
    const words = `PixelRoll recovery key for the library “${name.trim()}”\r\n\r\n${made.recovery}\r\n\r\nWhoever has this key can see every photo in the library. Keep it where you keep your passport.\r\nWithout it and without the passphrase, the photos are lost. Nobody can bring them back.\r\n`;
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <PageHeader title="Save the recovery key" description="The library is made once you have it." />
        <Notice tone="warning" title="There is no reset">
          If you lose both the passphrase and this key, your photos are gone. PixelRoll cannot open them, and neither can the services they are stored on.
        </Notice>
        {!checking && <Card id="recovery">
          <CardHeader>
            <CardTitle>Recovery key for {name.trim()}</CardTitle>
            <CardDescription>It opens the library when the passphrase is forgotten, also without PixelRoll. Whoever finds it can see every photo, so keep it where you keep your passport. It is shown only now, and you type it in next.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p data-testid="recovery-key" className="select-all break-words rounded-md border bg-muted/50 p-4 font-mono text-sm leading-7">
              {made.recovery}
            </p>
            <div className="flex flex-wrap gap-2 print:hidden">
              <Button type="button" variant="outline" onClick={() => window.print()}>
                <Printer aria-hidden /> Print
              </Button>
              <Button type="button" variant="outline" onClick={() => saveBlob(new Blob([words], { type: "text/plain" }), "PixelRoll recovery key.txt")}>
                <Download aria-hidden /> Save as a file
              </Button>
              <CopyButton value={made.recovery} label="Copy" />
            </div>
            <Button type="button" className="print:hidden" onClick={() => (setTyped(""), setWrong(null), setChecking(true))}>
              I have saved it
            </Button>
          </CardContent>
        </Card>}
        {checking && <form noValidate className="space-y-5 print:hidden" onSubmit={(e) => void finish(e)}>
          <Field id="recovery-again" label="Type it from what you saved" error={wrong ?? undefined} hint={pasted ? "You pasted it. Make sure that it is also kept somewhere else: the clipboard forgets it with the next thing you copy." : "This makes sure that your copy is right. Capitals and dashes do not matter."}>
            {(p) => <Textarea {...p} rows={3} autoComplete="off" spellCheck={false} className="font-mono" value={typed} onPaste={() => setPasted(true)} onChange={(e) => (setTyped(e.target.value), e.target.value || setPasted(false))} />}
          </Field>
          <div className="flex items-start gap-3 text-sm">
            <Checkbox id="understood" className="mt-0.5" checked={understood} onCheckedChange={setUnderstood} aria-labelledby="understood-label" />
            <label id="understood-label" htmlFor="understood">
              I have saved the recovery key. I know that without it and the passphrase my photos are lost, and that PixelRoll cannot help.
            </label>
          </div>
          {problem && <Notice tone="error">{problem}</Notice>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={busy} disabled={!understood || !typed.trim()}>
              Make the library
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => (setTyped(""), setPasted(false), setChecking(false))}>
              Show the key again
            </Button>
          </div>
        </form>}
      </div>
    );
  }

  return (
    <form noValidate className="mx-auto max-w-2xl space-y-6" onSubmit={(e) => void start(e)}>
      <PageHeader title="New library" description="A library has its own people, and its own policy." />
      <Field id="library-name" label="Name" error={noName ? "Enter a name." : undefined}>
        {(p) => <Input {...p} autoComplete="off" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      {offered && <ChoiceCards
        legend="Who can read the photos"
        name="library-kind"
        value={kind}
        onChange={setKind}
        choices={[
          { value: "plain", label: "PixelRoll can", help: "So that search, the map, shared links and the Immich app work. Choose this if you are not sure." },
          { value: "encrypted", label: "Only you, and those you give the passphrase", help: "Photos are encrypted in your browser. If you lose the passphrase and the recovery key, they are gone." },
        ]}
      />}
      {kind === "encrypted" && (
        <>
          <Notice tone="warning" title="Decide this now">
            A library cannot be changed to encrypted or back later. PixelRoll cannot reset the passphrase. Next you get a recovery key, which you have to save.
          </Notice>
          {passphrase.fields}
          <WhatIsKnown />
        </>
      )}
      {lasting.length > 0 && (
        <Notice tone="warning" title="Its photos will be locked">
          {lasting.map((r) => ruleText(r, names)).join(" ")} That is this workspace’s policy, also for a new library. You can choose another one on the library’s page before you add photos.
        </Notice>
      )}
      {problem && <Notice tone="error">{problem}</Notice>}
      <Button type="submit" loading={busy}>
        {kind === "encrypted" ? "Go on to the recovery key" : "Make the library"}
      </Button>
    </form>
  );
}
