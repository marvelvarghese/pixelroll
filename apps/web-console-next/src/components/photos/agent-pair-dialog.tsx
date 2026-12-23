"use client";

import * as React from "react";
import type { AgentPairing, HomeAgent } from "@saas/contracts/agents";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/session";
import { GUIDE, pairCommand } from "./agents";
import { Field, Notice } from "./page-parts";
import { useAgents, useStorageAction } from "./storage-data";

/** A name, then a code to type in at the computer, then word that it worked. */
export function AgentPairDialog({ orgId, known, onClose }: { orgId: string; known: HomeAgent[]; onClose: () => void }) {
  const { client, target } = useSession();
  const { busy, problem, run } = useStorageAction(orgId);
  const [name, setName] = React.useState("");
  const [wrong, setWrong] = React.useState<string | undefined>();
  const [pairing, setPairing] = React.useState<AgentPairing | null>(null);
  const [now, setNow] = React.useState(() => Date.now());
  const agents = useAgents(orgId, pairing ? 3000 : undefined);
  const before = React.useRef(new Set(known.map((a) => a.id)));
  const paired = pairing ? (agents.data?.find((a) => !before.current.has(a.id) && a.name === pairing.name) ?? null) : null;
  const left = pairing ? Date.parse(pairing.expiresAt) - now : 0;
  const old = pairing !== null && !paired && left <= 0;

  React.useEffect(() => {
    if (!pairing || paired) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pairing, paired]);

  const ask = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!name.trim()) return setWrong("Enter a name.");
    setWrong(undefined);
    const r = await run(() => client.photos.pairAgent(orgId, { name: name.trim() }));
    if (!r.ok) return;
    setNow(Date.now());
    setPairing(r.data);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{paired ? `${paired.name} is paired` : pairing ? `Pair ${pairing.name}` : "Pair a computer"}</DialogTitle>
          <DialogDescription>
            {paired ? "Two things are left to do at the computer." : pairing ? "Do this at the computer, in a terminal." : "Install the PixelRoll agent on a computer or NAS at home first. It only calls out, so nothing is opened to the internet."}
          </DialogDescription>
        </DialogHeader>

        {!pairing ? (
          <form noValidate className="space-y-5" onSubmit={(e) => void ask(e)}>
            <Field id="agent-name" label="What do you call this computer?" error={wrong}>
              {(p) => <Input {...p} autoComplete="off" maxLength={60} placeholder="NAS in the hall" value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <p className="text-sm">
              <Guide>How to install the agent</Guide>
            </p>
            {problem && <Notice tone="error">{problem.text}</Notice>}
            <DialogFooter className="gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                Get a code
              </Button>
            </DialogFooter>
          </form>
        ) : paired ? (
          <div className="space-y-5">
            <ol className="list-decimal space-y-4 pl-5 text-sm">
              <li className="space-y-2">
                <p>Say which folder PixelRoll may use, for example:</p>
                <Command text="pixelroll-agent folder add photos /srv/photos" />
              </li>
              <li className="space-y-2">
                <p>Have it start with the computer. This prints the last command to run:</p>
                <Command text="pixelroll-agent service install" />
              </li>
            </ol>
            <p className="text-sm">
              <Guide>Shares, face recognition and videos are in the guide</Guide>
            </p>
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-5">
            <ol className="list-decimal space-y-4 pl-5 text-sm">
              <li className="space-y-2">
                <p>Run this:</p>
                <Command text={pairCommand(target.url)} />
              </li>
              <li className="space-y-2">
                <p>It asks for this code:</p>
                {old ? (
                  <Notice tone="warning" live>
                    This code has run out.
                  </Notice>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <code className="rounded-md border bg-muted/50 px-4 py-2 text-2xl font-semibold tracking-widest" data-testid="pairing-code">
                      {pairing.code}
                    </code>
                    <CopyButton value={pairing.code} label="Copy the code" />
                  </div>
                )}
              </li>
            </ol>
            {!old && (
              <p className="text-sm text-muted-foreground">
                It works once, for {Math.max(1, Math.ceil(left / 60_000)) === 1 ? "one more minute" : `${Math.ceil(left / 60_000)} minutes`}. <span role="status">Waiting for {pairing.name}…</span>
              </p>
            )}
            {problem && <Notice tone="error">{problem.text}</Notice>}
            <DialogFooter className="gap-2">
              <Button variant="ghost" disabled={busy} onClick={onClose}>
                {old ? "Close" : "Cancel"}
              </Button>
              {old && (
                <Button loading={busy} onClick={() => void ask()}>
                  Get a new code
                </Button>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Guide({ children }: { children: React.ReactNode }) {
  return (
    <a className="rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={GUIDE} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function Command({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border bg-muted/50 py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 self-center break-all text-xs">{text}</code>
      <CopyButton value={text} variant="ghost" label="Copy" aria-label={`Copy ${text}`} />
    </div>
  );
}
