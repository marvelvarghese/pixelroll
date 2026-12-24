"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DeletionCode, DeletionFiles, DeletionPreview, DeletionWorkspace } from "@saas/contracts/deletion";
import { ChoiceCards, Field, LoadError, Notice } from "@/components/photos/page-parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";

/** Where people are told that it is done, signed in or not. */
export const DELETED_PATH = "/delete-account?done=1";

function usePreview() {
  const { client } = useSession();
  return useApiQuery<DeletionPreview>(qk.deletion(), () => wrap(() => client.auth.deletionPreview()));
}

/** The way there. Nothing where accounts cannot be deleted yet. */
export function DeleteAccountCard() {
  const preview = usePreview();
  if (!preview.data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Delete account</CardTitle>
      </CardHeader>
      <CardContent>
        <Button variant="outline" asChild>
          <Link href="/account/delete">Delete account</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

const names = (all: DeletionWorkspace[]) => new Intl.ListFormat("en").format(all.map((w) => w.name));

function Goes({ workspaces }: { workspaces: DeletionWorkspace[] }) {
  const ends = workspaces.filter((w) => w.what === "ends");
  const goesOn = workspaces.filter((w) => w.what === "goes_on");
  return (
    <section aria-labelledby="goes" className="space-y-2">
      <h2 id="goes" className="text-xl font-semibold tracking-tight">What goes</h2>
      <ul className="list-disc space-y-1.5 pl-5 text-sm">
        {ends.length > 0 && <li><strong className="font-semibold">{names(ends)}</strong>: albums, people, shared links and settings</li>}
        {goesOn.length > 0 && <li>You leave <strong className="font-semibold">{names(goesOn)}</strong>. Photos in libraries you share stay with the others. Photos only you could see are deleted.</li>}
        {ends.length > 0 && <li>Your subscription ends now</li>}
        <li>Phones, API keys, Immich passwords and home agents are signed out</li>
      </ul>
      <p className="text-sm text-muted-foreground">We keep invoices, as the law asks. Backups go within 30 days.</p>
    </section>
  );
}

/** Everything about deleting this account: what goes, what becomes of the files, and the proof that it is you. */
export function DeleteAccount() {
  const { client } = useSession();
  const router = useRouter();
  const preview = usePreview();
  const [files, setFiles] = React.useState<DeletionFiles | null>(null);
  const [asked, setAsked] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState<DeletionCode | null>(null);
  const [code, setCode] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [wrong, setWrong] = React.useState<{ code?: string; confirm?: string; other?: string }>({});
  const [busy, setBusy] = React.useState(false);

  if (preview.loading) return <Skeleton className="h-64 w-full" />;
  if (!preview.data) return preview.error?.code === "not_found" ? <Notice title="Accounts cannot be deleted here yet" /> : <LoadError what="your account" error={preview.error ?? { code: "internal_error", message: "" }} onRetry={preview.reload} />;
  const others = preview.data.workspaces.filter((w) => w.what === "goes_on");
  const ends = preview.data.workspaces.some((w) => w.what === "ends");
  const { workspaces, email, storage, encryptedLibraries } = preview.data;
  const first = workspaces.filter((w) => w.what === "hand_over");

  const send = async () => {
    setAsked(true);
    setProblem(null);
    if (!files) return;
    setSending(true);
    const r = await wrap(() => client.auth.deletionCode());
    setSending(false);
    if (!r.ok) return setProblem(r.error.code === "rate_limited" ? "Too many codes. Wait a minute." : "The code could not be sent. Try again.");
    setCode("");
    setWrong({});
    setSent(r.data);
  };

  const remove = async () => {
    if (!sent || !files) return;
    const bad = {
      ...(confirm.trim().toLowerCase() === email.toLowerCase() ? {} : { confirm: `Type ${email}` }),
      ...(/^\d{6}$/.test(code.trim()) ? {} : { code: "Six digits, from the email" }),
    };
    setWrong(bad);
    if (Object.keys(bad).length) return;
    setBusy(true);
    const r = await wrap(() => client.auth.deleteAccount({ confirm: confirm.trim(), challengeId: sent.challengeId, code: code.trim(), files }));
    setBusy(false);
    // That page puts the dead session away: without one, this page would send them to sign in.
    if (r.ok) return router.push(DELETED_PATH);
    if (r.error.code === "code_wrong") return setWrong({ code: "That code is not right, or no longer good" });
    if (r.error.code === "workspace_needs_owner") {
      setSent(null);
      preview.reload();
      return;
    }
    setWrong({ other: "That did not work, and nothing was deleted. Try again." });
  };

  if (first.length > 0)
    return (
      <section aria-labelledby="first" className="space-y-3">
        <h2 id="first" className="text-xl font-semibold tracking-tight">Give these another owner first</h2>
        <p className="text-sm text-muted-foreground">Others are in them, and only you own them. Make one of them an owner, or remove everybody else.</p>
        <ul className="divide-y border-y">
          {first.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{w.name}</span>
              <Button variant="outline" asChild>
                <Link href={`/orgs/${w.slug}/settings/members`} aria-label={`Members of ${w.name}`}>Members</Link>
              </Button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <div className="max-w-2xl space-y-8">
      <Goes workspaces={workspaces} />
      <div className="space-y-2">
        <ChoiceCards<DeletionFiles>
          legend={ends || others.length === 0 ? "Your photo files, on your own storage" : "The files of photos only you could see"}
          name="files"
          value={files}
          onChange={setFiles}
          {...(storage?.length ? { hint: storage.map((s) => `${s.files.toLocaleString("en")} ${s.files === 1 ? "file" : "files"} on ${s.name}`).join(", ") } : {})}
          choices={[
            { value: "keep", label: "Leave them there", help: ends || others.length === 0 ? "Nothing on your storage is touched." : "" },
            { value: "delete", label: "Delete them too", help: "Every file PixelRoll put there goes, for good. Files that were there before stay." },
          ]}
        />
        {others.length > 0 && files !== "delete" && <Notice tone="warning" title={`Files left on the storage of ${names(others)}`}>Whoever owns that storage can open them, private and locked photos too. You no longer can.</Notice>}
        {encryptedLibraries > 0 && files !== "delete" && <Notice tone="warning" title="Encrypted photos cannot be opened after this">Download them first if you want to keep them.</Notice>}
        {asked && !files && <p role="alert" className="text-sm font-medium text-destructive-text">Choose one</p>}
      </div>
      <div className="space-y-3">
        <p className="text-sm font-medium">This cannot be undone.</p>
        {problem && <Notice tone="error" title={problem} />}
        <Button variant="destructive" loading={sending} onClick={() => void send()}>Email me a code</Button>
      </div>

      <Dialog open={sent !== null} onOpenChange={(on) => !on && !busy && setSent(null)}>
        <DialogContent>
          <form
            noValidate
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void remove();
            }}
          >
            <DialogHeader>
              <DialogTitle>Delete your account?</DialogTitle>
              <DialogDescription>{files === "delete" ? "Your account and your photo files go, for good." : "Your account goes, for good. Your photo files stay where they are."}</DialogDescription>
            </DialogHeader>
            <Field id="delete-code" label={`Code sent to ${sent?.emailHint ?? ""}`} error={wrong.code}>
              {(p) => <Input {...p} autoComplete="one-time-code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
            {sent?.code && <p className="text-sm text-muted-foreground">Code for testing: <code className="font-mono">{sent.code}</code></p>}
            <Field id="delete-confirm" label="Your email address" error={wrong.confirm}>
              {(p) => <Input {...p} type="email" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
            </Field>
            {wrong.other && <p role="alert" className="text-sm font-medium text-destructive-text">{wrong.other}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setSent(null)}>Cancel</Button>
              <Button type="submit" variant="destructive" loading={busy}>Delete my account</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
