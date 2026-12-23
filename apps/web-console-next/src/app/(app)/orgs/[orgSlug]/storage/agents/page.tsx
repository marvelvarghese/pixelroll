"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { House, Plus } from "lucide-react";
import type { HomeAgent } from "@saas/contracts/agents";
import type { StorageConnection } from "@saas/contracts/photos";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentPairDialog, Command, Guide } from "@/components/photos/agent-pair-dialog";
import { agentRuns, agentStatus, folderText, revokeText, storageOn } from "@/components/photos/agents";
import { Field, LoadError, Notice, PageHeader, SectionTabs } from "@/components/photos/page-parts";
import { canManage } from "@/components/photos/problems";
import { useAgents, useConnections, useStorageAction } from "@/components/photos/storage-data";
import { storageTabs } from "@/components/photos/storage";
import { useSession } from "@/lib/session";

export default function AgentsPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const { client } = useSession();
  const agents = useAgents(orgId, 10_000);
  const connections = useConnections(orgId);
  const { busy, problem, setProblem, run } = useStorageAction(orgId);
  const [open, setOpen] = React.useState<{ what: "pair" } | { what: "rename" | "revoke"; agent: HomeAgent } | null>(null);
  const start = (what: NonNullable<typeof open>) => {
    setProblem(null);
    setOpen(what);
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Storage" description="Your photos live on storage you connect. PixelRoll only keeps track of them.">
        {manage && (agents.data?.length ?? 0) > 0 && (
          <Button onClick={() => start({ what: "pair" })}>
            <Plus aria-hidden /> Pair a computer
          </Button>
        )}
      </PageHeader>
      <SectionTabs label="Storage" tabs={storageTabs(slug)} />
      <p className="max-w-2xl text-sm text-muted-foreground">
        An agent is a small program on a computer or NAS at home. It lets PixelRoll keep photos in a folder there, find faces with a server of yours, and convert large videos. It only calls out, and does what you set up on that computer. <Guide>Read the guide</Guide>
      </p>

      {problem && open === null && <Notice tone="error">{problem.text}</Notice>}
      {agents.error && <LoadError what="your agents" error={agents.error} onRetry={agents.reload} stale={agents.data !== null} />}

      {agents.data === null ? (
        agents.loading && (
          <div role="status" aria-label="Loading" className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-44 rounded-xl" />
            <Skeleton className="h-44 rounded-xl" />
          </div>
        )
      ) : agents.data.length === 0 ? (
        <EmptyState
          icon={House}
          title="No computers paired yet"
          description={manage ? "Install the agent at home, then pair it with a code." : "Owners and admins of this workspace can pair one."}
          {...(manage ? { primaryAction: { label: "Pair a computer", onClick: () => start({ what: "pair" }) } } : {})}
        />
      ) : (
        <ul className="grid items-start gap-4 lg:grid-cols-2">
          {agents.data.map((a) => (
            <li key={a.id}>
              <AgentCard agent={a} storage={connections.data && storageOn(a.id, connections.data)} slug={slug} manage={manage} busy={busy} onRename={() => start({ what: "rename", agent: a })} onRevoke={() => start({ what: "revoke", agent: a })} />
            </li>
          ))}
        </ul>
      )}

      {open?.what === "pair" && <AgentPairDialog orgId={orgId} known={agents.data ?? []} onClose={() => setOpen(null)} />}
      {open?.what === "rename" && (
        <RenameDialog
          agent={open.agent}
          busy={busy}
          problem={problem?.text ?? null}
          onClose={() => setOpen(null)}
          onSave={async (name) => (await run(() => client.photos.renameAgent(orgId, open.agent.id, { name }), (a) => `It is called ${a.name} now.`)).ok}
        />
      )}
      {open?.what === "revoke" && (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setOpen(null)}
          title="Revoke this agent?"
          description={revokeText(open.agent, connections.data && storageOn(open.agent.id, connections.data))}
          resourceName={open.agent.name}
          confirmLabel="Revoke"
          onConfirm={async () => void (await run(() => client.photos.revokeAgent(orgId, open.agent.id), `${open.agent.name} was revoked.`))}
        />
      )}
    </div>
  );
}

function AgentCard({ agent: a, storage, slug, manage, busy, onRename, onRevoke }: { agent: HomeAgent; storage: StorageConnection[] | null; slug: string; manage: boolean; busy: boolean; onRename: () => void; onRevoke: () => void }) {
  const status = agentStatus(a);
  const runs = agentRuns(a);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{a.name}</span> <Badge variant={status.tone}>{status.label}</Badge>
        </CardTitle>
        <CardDescription>
          {runs}
          {!a.online && a.lastSeenAt && (
            <>
              {runs && ". "}Last seen <time dateTime={a.lastSeenAt}>{new Date(a.lastSeenAt).toLocaleString()}</time>
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!a.lastSeenAt && !a.online ? (
          <div className="space-y-2 text-sm">
            <p>Have it start with that computer. This prints the last command to run:</p>
            <Command text="pixelroll-agent service install" />
          </div>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm">
            <dt className="text-muted-foreground">Folders</dt>
            <dd>
              {a.folders.length === 0
                ? "None yet"
                : a.folders.map((f) => (
                    <div key={f.name} className="break-words">
                      <span className="font-medium">{f.name}</span> <span className="text-muted-foreground">{folderText(f)}</span>
                    </div>
                  ))}
            </dd>
            <dt className="text-muted-foreground">Faces and text</dt>
            <dd>{a.ml ? "With your own server" : "Not set up"}</dd>
            <dt className="text-muted-foreground">Large videos</dt>
            <dd>{a.transcode ? "Converted here" : "Not set up"}</dd>
            {storage && storage.length > 0 && (
              <>
                <dt className="text-muted-foreground">Used as</dt>
                <dd className="flex flex-wrap gap-x-3 gap-y-1">
                  {storage.map((c) => (
                    <Link key={c.id} className="break-words rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`/orgs/${slug}/storage/${c.id}`}>
                      {c.label}
                    </Link>
                  ))}
                </dd>
              </>
            )}
          </dl>
        )}
        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={onRename}>
              Rename<span className="sr-only"> {a.name}</span>
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onRevoke}>
              Revoke<span className="sr-only"> {a.name}</span>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RenameDialog({ agent, busy, problem, onClose, onSave }: { agent: HomeAgent; busy: boolean; problem: string | null; onClose: () => void; onSave: (name: string) => Promise<boolean> }) {
  const [name, setName] = React.useState(agent.name);
  const [wrong, setWrong] = React.useState<string | undefined>();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setWrong("Enter a name.");
    setWrong(undefined);
    if (await onSave(name.trim())) onClose();
  };
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename {agent.name}</DialogTitle>
          <DialogDescription>Only what it is called here changes.</DialogDescription>
        </DialogHeader>
        <form noValidate className="space-y-5" onSubmit={(e) => void submit(e)}>
          <Field id="agent-rename" label="Name" error={wrong}>
            {(p) => <Input {...p} autoComplete="off" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          {problem && <Notice tone="error">{problem}</Notice>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
