"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Layers, Plus } from "lucide-react";
import type { StorageConnection } from "@saas/contracts/photos";
import type { PlacementStrategy, Rebalance, StoragePool } from "@saas/contracts/placement";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { HardLockDialog, useMovedLocks } from "@/components/photos/hard-lock-dialog";
import { Field, LoadError, Meter, Notice, PageHeader, SectionTabs } from "@/components/photos/page-parts";
import { connectionStatus, photosErrorMessage, spaceOf } from "@/components/photos/photos";
import { hardLocks, type HardLock } from "@/components/photos/policy";
import { canManage } from "@/components/photos/problems";
import { useConnections, usePools, useRebalances, useStorageAction } from "@/components/photos/storage-data";
import { STRATEGIES, poolForm, poolProblems, poolSpace, rebalanceText, storageTabs, type PoolForm } from "@/components/photos/storage";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function PoolsPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} manage={canManage(org.role)} />}</OrgScope>;
}

function Inner({ orgId, slug, manage }: { orgId: string; slug: string; manage: boolean }) {
  const { client } = useSession();
  const pools = usePools(orgId);
  const connections = useConnections(orgId);
  const rebalances = useRebalances(orgId);
  const { busy, problem, setProblem, run } = useStorageAction(orgId);
  /** The pool being changed; "new" for one that is made. */
  const [editing, setEditing] = React.useState<StoragePool | "new" | null>(null);
  const [asking, setAsking] = React.useState<{ what: "delete"; pool: StoragePool } | { what: "rebalance"; pool: StoragePool | null } | null>(null);
  /** The locks a changed pool brings to other storage, until a person has answered. */
  const [locking, setLocking] = React.useState<{ locks: HardLock[]; answer: (yes: boolean) => void } | null>(null);
  const cons = connections.data;
  const byId = new Map(cons?.map((c) => [c.id, c]));
  const names = { pool: (id: string) => pools.data?.find((p) => p.id === id)?.name ?? "a removed pool", connection: (id: string) => byId.get(id)?.label ?? "a removed connection" };
  const movedLocks = useMovedLocks(orgId);
  const going = (p: StoragePool) => rebalances.data?.some((r) => r.state === "running" && r.poolId === p.id) ?? false;

  const save = async (f: PoolForm): Promise<boolean> => {
    const input = { name: f.name.trim(), strategy: f.strategy, connectionIds: f.connectionIds };
    if (editing === "new" || editing === null) return (await run(() => client.storagePlacement.createPool(orgId, input), (p) => `${p.name} is saved.`)).ok;
    // Only what was changed here: another person may have changed the rest since.
    const same = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
    const patch = { ...(input.name === editing.name ? {} : { name: input.name }), ...(input.strategy === editing.strategy ? {} : { strategy: input.strategy }), ...(same(input.connectionIds, editing.connectionIds) ? {} : { connectionIds: input.connectionIds }) };
    if (Object.keys(patch).length === 0) return true;
    const send = (accepted: boolean) => run(() => client.storagePlacement.updatePool(orgId, editing.id, { ...patch, ...(accepted ? { acceptCompliance: true } : {}) }), (p) => `${p.name} is saved.`);
    let r = await send(false);
    if (!r.ok && r.error.code === "confirmation_required") {
      const now = await wrap(() => client.storagePlacement.policies(orgId));
      if (!now.ok) {
        setProblem({ code: now.error.code, text: photosErrorMessage(now.error.code, "The policies that use this pool could not be read. Try again in a moment.") });
        return false;
      }
      setProblem(null);
      const locks = now.data.flatMap((p) => hardLocks(p.rules)).filter((x) => x.lock.pool === editing.id);
      // Gone meanwhile: there is nothing to say yes to.
      if (locks.length === 0) r = await send(false);
      else {
        if (!(await new Promise<boolean>((answer) => setLocking({ locks, answer })))) return false;
        r = await send(true);
      }
    }
    if (!r.ok && r.error.code === "policy_invalid") setProblem({ code: "policy_invalid", text: "A policy locks photos in this pool, and without that connection no bucket in it could. Keep one that was made with Object Lock, or change the policy first." });
    return r.ok;
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Storage" description="Your photos live on storage you connect. PixelRoll only keeps track of them.">
        {manage && (pools.data?.length ?? 0) > 0 && (
          <Button onClick={() => (setProblem(null), setEditing("new"))}>
            <Plus aria-hidden /> New pool
          </Button>
        )}
      </PageHeader>
      <SectionTabs label="Storage" tabs={storageTabs(slug)} />
      <p className="max-w-2xl text-sm text-muted-foreground">A pool is a group of connections that a policy can name together, such as “our own servers”. You only need pools if you write policies; without them, photos go by what each connection is used for.</p>

      {problem && editing === null && <Notice tone="error">{problem.text}</Notice>}
      {pools.error && <LoadError what="the pools" error={pools.error} onRetry={pools.reload} stale={pools.data !== null} />}
      {connections.error && pools.data && !cons && <LoadError what="your connections" error={connections.error} onRetry={connections.reload} />}

      {pools.data === null ? (
        pools.loading && (
          <div role="status" aria-label="Loading" className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-44 rounded-xl" />
            <Skeleton className="h-44 rounded-xl" />
          </div>
        )
      ) : pools.data.length === 0 ? (
        cons && cons.length === 0 ? (
          <EmptyState icon={Layers} title="No pools, and no storage yet" description="A pool groups connections, so connect some storage first." {...(manage ? { primaryAction: { label: "Add storage", href: `/orgs/${slug}/storage/new` } } : {})} />
        ) : (
          <EmptyState icon={Layers} title="No pools yet" description={manage ? "Make one when a policy should say “one copy here, one copy there”." : "Owners and admins can make them."} {...(manage ? { primaryAction: { label: "New pool", onClick: () => (setProblem(null), setEditing("new")) } } : {})} />
        )
      ) : (
        <ul className="grid items-start gap-4 lg:grid-cols-2">
          {pools.data.map((p) => (
            <li key={p.id}>
              <PoolCard
                pool={p}
                members={cons ? p.connectionIds.map((id) => byId.get(id)).filter((c) => c !== undefined) : null}
                slug={slug}
                manage={manage}
                busy={busy}
                going={going(p)}
                onEdit={() => (setProblem(null), setEditing(p))}
                onDelete={() => setAsking({ what: "delete", pool: p })}
                onRebalance={() => setAsking({ what: "rebalance", pool: p })}
              />
            </li>
          ))}
        </ul>
      )}

      <Rebalances
        all={rebalances}
        names={names}
        manage={manage}
        busy={busy}
        canStart={(cons?.length ?? 0) > 1}
        onStart={async () => {
          if (movedLocks({})) setAsking({ what: "rebalance", pool: null });
          else await run(() => client.storagePlacement.rebalance(orgId), "Rebalancing has started.");
        }}
        onCancel={(r) => run(() => client.storagePlacement.cancelRebalance(orgId, r.id), "Stopped. Copies that had not begun to move stay where they are.")}
      />

      {editing !== null && cons && <PoolDialog key={editing === "new" ? "new" : editing.id} pool={editing === "new" ? null : editing} connections={cons} busy={busy} problem={problem?.text ?? null} onClose={() => setEditing(null)} onSave={save} />}
      <HardLockDialog
        orgId={orgId}
        locks={locking?.locks ?? null}
        onClose={() => {
          locking?.answer(false);
          setLocking(null);
        }}
        onConfirm={() => locking?.answer(true)}
      />
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title={asking.what === "delete" ? "Delete this pool?" : asking.pool ? "Rebalance this pool?" : "Rebalance all storage?"}
          description={asking.what === "delete" ? "Its connections and the photos on them stay as they are. A pool that a policy uses cannot be deleted." : `Copies move until they lie ${asking.pool ? `as “${STRATEGIES[asking.pool.strategy].label}” would put them now` : "where your policies want them"}. Each is checked in its new place before the old file is deleted. It uses traffic, and you can stop it.`}
          resourceName={asking.pool?.name}
          confirmLabel={asking.what === "delete" ? "Delete" : "Rebalance"}
          destructive={asking.what === "delete"}
          onConfirm={async () => {
            const { what, pool } = asking;
            if (what === "delete") await run(() => client.storagePlacement.deletePool(orgId, asking.pool.id), `${asking.pool.name} was deleted.`);
            else await run(() => client.storagePlacement.rebalance(orgId, pool ? { poolId: pool.id } : {}), "Rebalancing has started.");
          }}
        >
          {asking.what === "rebalance" && movedLocks(asking.pool ? { pool: asking.pool.id } : {})}
        </ConfirmDialog>
      )}
    </div>
  );
}

function PoolCard({ pool, members, slug, manage, busy, going, onEdit, onDelete, onRebalance }: { pool: StoragePool; members: StorageConnection[] | null; slug: string; manage: boolean; busy: boolean; going: boolean; onEdit: () => void; onDelete: () => void; onRebalance: () => void }) {
  const space = members && poolSpace(members);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="break-words">{pool.name}</CardTitle>
        <CardDescription>
          {STRATEGIES[pool.strategy].label}. {STRATEGIES[pool.strategy].help}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!members ? (
          <Skeleton className="h-16" />
        ) : members.length === 0 ? (
          <Notice tone="warning">Its connections were removed. A policy that uses it has nowhere to put copies.</Notice>
        ) : (
          <>
            <ul className="space-y-3 text-sm">
              {members.map((c) => {
                const s = spaceOf(c);
                const status = connectionStatus(c);
                return (
                  <li key={c.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <Link className="break-words rounded font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`/orgs/${slug}/storage/${c.id}`}>
                          {c.label}
                        </Link>
                        {status.tone !== "success" && <Badge variant={status.tone}>{status.label}</Badge>}
                      </span>
                      <span className="text-muted-foreground">{s.text}</span>
                    </div>
                    {s.share !== null && <Meter share={s.share} label={`Space used on ${c.label}`} />}
                  </li>
                );
              })}
            </ul>
            {members.length > 1 && <p className="text-sm">Together: {space!.text}</p>}
          </>
        )}
        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy || !members} onClick={onEdit}>
              Edit<span className="sr-only"> {pool.name}</span>
            </Button>
            {(members?.length ?? 0) > 1 && (
              <Button variant="outline" size="sm" disabled={busy || going} onClick={onRebalance}>
                {going ? "Rebalancing" : "Rebalance"}
                <span className="sr-only"> {pool.name}</span>
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={busy} onClick={onDelete}>
              Delete<span className="sr-only"> {pool.name}</span>
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PoolDialog({ pool, connections, busy, problem, onClose, onSave }: { pool: StoragePool | null; connections: StorageConnection[]; busy: boolean; problem: string | null; onClose: () => void; onSave: (f: PoolForm) => Promise<boolean> }) {
  const [form, setForm] = React.useState<PoolForm>(() => poolForm(pool));
  const [tried, setTried] = React.useState(false);
  const wrong = tried ? poolProblems(form) : {};
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(poolProblems(form)).length === 0 && (await onSave(form))) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{pool ? `Edit ${pool.name}` : "New pool"}</DialogTitle>
          <DialogDescription>{pool ? "Copies that are stored already stay where they are until you rebalance." : "Choose the connections, and how a photo picks one of them."}</DialogDescription>
        </DialogHeader>
        <form noValidate className="space-y-5" onSubmit={(e) => void submit(e)}>
          <Field id="pool-name" label="Name" error={wrong.name}>
            {(p) => <Input {...p} autoComplete="off" placeholder="Our own servers" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <fieldset className="space-y-2" aria-describedby={wrong.connectionIds ? "pool-members-error" : undefined}>
            <legend className="text-sm font-medium">Connections</legend>
            {wrong.connectionIds && (
              <p id="pool-members-error" className="text-xs font-medium text-destructive-text">
                {wrong.connectionIds}
              </p>
            )}
            <ul className="max-h-60 divide-y overflow-y-auto rounded-md border">
              {connections.map((c) => (
                <li key={c.id} className="flex items-center gap-3 px-3 text-sm">
                  <Checkbox id={`pool-con-${c.id}`} checked={form.connectionIds.includes(c.id)} onCheckedChange={(on) => setForm({ ...form, connectionIds: on ? [...form.connectionIds, c.id] : form.connectionIds.filter((x) => x !== c.id) })} />
                  <label htmlFor={`pool-con-${c.id}`} className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-between gap-3">
                    <span className="break-words">{c.label}</span>
                    <span className="shrink-0 text-muted-foreground">{spaceOf(c).text}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <Field id="pool-strategy" label="How a photo picks one" hint={STRATEGIES[form.strategy].help}>
            {(p) => (
              <Select value={form.strategy} onValueChange={(v) => setForm({ ...form, strategy: v as PlacementStrategy })}>
                <SelectTrigger {...p}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(STRATEGIES) as PlacementStrategy[]).map((s) => (
                    <SelectItem key={s} value={s}>
                      {STRATEGIES[s].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          {problem && <Notice tone="error">{problem}</Notice>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {pool ? "Save" : "Make pool"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Rebalances({ all, names, manage, busy, canStart, onStart, onCancel }: { all: { data: Rebalance[] | null; error: { code: string; message: string } | null; reload: () => void }; names: Parameters<typeof rebalanceText>[1]; manage: boolean; busy: boolean; canStart: boolean; onStart: () => Promise<unknown>; onCancel: (r: Rebalance) => Promise<unknown> }) {
  const [asking, setAsking] = React.useState(false);
  const everything = all.data?.some((r) => r.state === "running" && r.poolId === null && r.connectionId === null) ?? false;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64 space-y-1.5">
            <CardTitle>Rebalancing</CardTitle>
            <CardDescription>Nothing moves just because you add storage. A connection that is over 90% full is brought down to 80% by itself; for anything else, start it here.</CardDescription>
          </div>
          {manage && canStart && (
            <Button variant="outline" size="sm" disabled={busy || everything} onClick={() => setAsking(true)}>
              Rebalance everything
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {all.error && !all.data ? (
          <LoadError what="rebalancing" error={all.error} onRetry={all.reload} />
        ) : !all.data ? (
          <Skeleton className="h-12" />
        ) : all.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No copies have been moved this way yet.</p>
        ) : (
          <ul className="divide-y">
            {all.data.slice(0, 10).map((r) => {
              const t = rebalanceText(r, names);
              return (
                <li key={r.id} className="space-y-2 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-64">
                      <p className="break-words font-medium">{t.title}</p>
                      <p className="text-muted-foreground" {...(r.state === "running" ? { role: "status" } : {})}>
                        <time dateTime={r.startedAt}>{new Date(r.startedAt).toLocaleString()}</time> · {t.detail}
                      </p>
                    </div>
                    {manage && r.state === "running" && (
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => void onCancel(r)}>
                        Stop<span className="sr-only"> {t.title}</span>
                      </Button>
                    )}
                  </div>
                  {r.state === "running" && r.planned > 0 && <Meter share={r.moved / r.planned} label={`${t.title}: moved so far`} tone="primary" />}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Rebalance everything?" description="Copies move between your connections until they lie where they would go if they were added now. Each is checked in its new place before the old file is deleted. It uses traffic, and you can stop it." confirmLabel="Rebalance" destructive={false} onConfirm={async () => void (await onStart())} />
    </Card>
  );
}
