"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import type { PhotoAlbum, StorageConnection } from "@saas/contracts/photos";
import type { PolicyProblem, PolicyRule, StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/lib/session";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/cn";
import { Field, Notice, PageHeader } from "./page-parts";
import { usePeople, type People } from "./people";
import { ALL_POOL, FIELDS, KINDS, PRESETS, SPREAD_LABEL, formOf, newHardLocks, newRule, poolOfAll, presetRules, rulesOf, sameRules, serverProblems, usable, warningText, type Condition, type Field as ConditionField, type Preset, type Problems, type RuleForm, type Unit } from "./policy";
import { RuleProtection } from "./policy-protection";
import { PolicyTrial } from "./policy-trial";
import { dayHere } from "./describe";
import { plural } from "./storage";
import { usePhotosQuery, useStorageAction } from "./storage-data";

/** A policy as a form over its rules, with what it would do to the newest photos beside it. */
export function PolicyEditor({ orgId, slug, policy: now, pools, connections }: { orgId: string; slug: string; policy: StoragePolicy | null; pools: StoragePool[]; connections: StorageConnection[] }) {
  const { client } = useSession();
  const router = useRouter();
  const { busy, problem, setProblem, run } = useStorageAction(orgId);
  const people = usePeople(orgId);
  const albums = usePhotosQuery(orgId, ["albums"], () => client.albums.list(orgId));
  // As it was when it was opened here: what changes meanwhile does not take a person's words away.
  const [policy, setPolicy] = React.useState(now);
  const [name, setName] = React.useState(policy?.name ?? "");
  const [isDefault, setIsDefault] = React.useState(policy?.isDefault ?? false);
  const [form, setForm] = React.useState<RuleForm[]>(() => formOf(policy?.rules ?? []));
  const [wrong, setWrong] = React.useState<Problems>({});
  const [asking, setAsking] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  const [locking, setLocking] = React.useState(false);
  const box = React.useRef<HTMLFormElement>(null);
  const said = React.useId();
  const [moved, setMoved] = React.useState("");

  const made = rulesOf(form);
  const rules = "rules" in made ? made.rules : null;
  const changed = name.trim() !== (policy?.name ?? "") || isDefault !== (policy?.isDefault ?? false) || (form.length > 0 && (!rules || !sameRules(rules, policy?.rules ?? [])));
  useUnsavedChangesGuard(changed && !leaving);
  const take = (p: StoragePolicy) => {
    setPolicy(p);
    setName(p.name);
    setIsDefault(p.isDefault);
    setForm(formOf(p.rules));
    setWrong({});
  };
  React.useEffect(() => {
    if (now && policy && now.version > policy.version && !changed) take(now);
  }, [now, policy, changed]);

  const list = `/orgs/${slug}/storage/policies`;
  const change = (i: number, patch: Partial<RuleForm>) => setForm(form.map((r, x) => (x === i ? { ...r, ...patch } : r)));
  const move = (i: number, by: 1 | -1) => {
    const next = [...form];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setForm(next);
    setWrong({});
    setMoved(`Rule ${i + 1} is now rule ${i + by + 1}.`);
  };

  /** A preset names every connection, so it needs a pool that holds them. */
  const start = async (p: Preset) => {
    let pool = poolOfAll(pools, connections);
    if (!pool) {
      const r = await run(() => client.storagePlacement.createPool(orgId, { name: ALL_POOL, connectionIds: usable(connections).map((c) => c.id) }), (x) => `A pool called ${x.name} was made for it.`);
      if (!r.ok) return;
      pool = r.data;
    }
    if (!name.trim()) setName(p.label);
    setForm(formOf(presetRules(p, pool.id)));
  };

  const toFirstProblem = () => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const problems: Problems = { ...("problems" in made ? made.problems : {}), ...(name.trim() ? {} : { name: "Enter a name." }) };
    setWrong(problems);
    if (!rules || Object.keys(problems).length) return void toFirstProblem();
    if (newHardLocks(rules, policy?.rules ?? []).length) return setLocking(true);
    await store(rules);
  };
  const store = async (rules: PolicyRule[]) => {
    const input = { name: name.trim(), rules, isDefault, ...(rules.some((x) => x.lock?.mode === "compliance") ? { acceptCompliance: true } : {}) };
    const r = await run(() => (policy ? client.storagePlacement.updatePolicy(orgId, policy.id, { ...input, version: policy.version }) : client.storagePlacement.createPolicy(orgId, input)), "Saved. PixelRoll now sees to it that every photo has these copies.");
    if (!r.ok) {
      const list = r.error.details?.problems;
      if (r.error.code === "policy_invalid" && Array.isArray(list)) {
        setWrong(serverProblems(list as PolicyProblem[], form));
        setProblem({ code: "", text: "Some of the rules need fixing." });
        toFirstProblem();
      }
      return;
    }
    if (policy) return take(r.data);
    setLeaving(true);
    router.replace(`${list}/${r.data.id}`);
  };

  const remove = async () => {
    const r = await run(() => client.storagePlacement.deletePolicy(orgId, policy!.id), `${policy!.name} was deleted.`);
    if (!r.ok) return;
    setLeaving(true);
    router.push(list);
  };

  if (pools.length === 0 && usable(connections).length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="New policy" />
        <Notice
          tone="warning"
          action={
            <Button asChild size="sm">
              <Link href={`/orgs/${slug}/storage/new`}>Add storage</Link>
            </Button>
          }
        >
          A policy says which storage photos go to, so connect some first.
        </Notice>
      </div>
    );
  }

  return (
    <form ref={box} noValidate onSubmit={(e) => void save(e)} className="space-y-6" aria-describedby={said}>
      <PageHeader title={policy?.name ?? "New policy"} description="The first rule that fits a photo decides. A photo no rule fits goes by what your connections are used for.">
        {policy && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => setAsking(true)}>
            Delete
          </Button>
        )}
        <Button type="submit" loading={busy} disabled={!changed}>
          Save
        </Button>
      </PageHeader>

      {problem && (
        <Notice
          tone="error"
          action={
            problem.code === "conflict" && (
              <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
                Load it again
              </Button>
            )
          }
        >
          {problem.code === "conflict" ? "Somebody else changed this policy while you had it open. Load it again to see their version; your changes here are lost then." : problem.code === "policy_in_use" ? "This policy is in use: it is the default, or a library follows it. Choose another for them first." : problem.text}
        </Notice>
      )}
      {policy?.warnings.map((w) => (
        <Notice key={w.at + w.problem} tone="warning">
          {warningText(w)}
        </Notice>
      ))}

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-5 p-6">
              <Field id="policy-name" label="Name" error={wrong.name}>
                {(p) => <Input {...p} autoComplete="off" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}
              </Field>
              <div className="flex items-start gap-3">
                <Switch id="policy-default" aria-labelledby="policy-default-label" checked={isDefault} onCheckedChange={setIsDefault} className="mt-0.5" />
                <div>
                  <label id="policy-default-label" htmlFor="policy-default" className="text-sm font-medium">
                    Use it for every library
                  </label>
                  <p className="text-sm text-muted-foreground">Unless a library’s owner chose another.</p>
                </div>
              </div>
            </CardContent>
          </Card>

          {form.length === 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>Start from</CardTitle>
                <CardDescription>You can change everything after.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {wrong[""] && <Notice tone="error">{wrong[""]}</Notice>}
                <ul className="grid gap-2 sm:grid-cols-3">
                  {PRESETS.map((p) => (
                    <li key={p.id}>
                      <button type="button" disabled={busy} onClick={() => void start(p)} className="h-full w-full rounded-md border p-4 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                        <span className="block font-medium">{p.label}</span>
                        <span className="mt-1 block text-muted-foreground">{p.help}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Button type="button" variant="outline" onClick={() => setForm([newRule(pools[0]?.id ?? "")])}>
                  Start with an empty rule
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              <ol className="space-y-4">
                {form.map((r, i) => (
                  <li key={r.key}>
                    <RuleCard
                      rule={r}
                      i={i}
                      last={i === form.length - 1}
                      wrong={wrong}
                      pools={pools}
                      albums={albums.data ?? []}
                      people={people}
                      onChange={(patch) => change(i, patch)}
                      onMove={(by) => move(i, by)}
                      onRemove={() => {
                        setForm(form.filter((_, x) => x !== i));
                        setWrong({});
                        setMoved(`Rule ${i + 1} is gone.`);
                      }}
                    />
                  </li>
                ))}
              </ol>
              <Button type="button" variant="outline" disabled={form.length >= 50} onClick={() => setForm([...form, newRule(pools[0]?.id ?? "")])}>
                <Plus aria-hidden /> Add a rule
              </Button>
              {pools.length === 0 && (
                <Notice tone="warning">
                  Rules name pools, and there are none yet.{" "}
                  <Link className="underline underline-offset-4" href={`/orgs/${slug}/storage/pools`}>
                    Make one
                  </Link>
                </Notice>
              )}
            </>
          )}
          <p id={said} className="text-sm text-muted-foreground">
            Saving makes the copies a rule asks for, also of photos you have already. Copies it no longer asks for stay until you rebalance.
          </p>
          <p className="sr-only" role="status">
            {moved}
          </p>
          {rules && <Json rules={rules} />}
        </div>
        <PolicyTrial orgId={orgId} slug={slug} rules={form.length ? rules : null} connections={connections} />
      </div>

      <ConfirmDialog
        open={locking}
        onOpenChange={setLocking}
        title="Lock photos so that nobody can delete them?"
        description={
          <span className="block space-y-2">
            {(rules ? newHardLocks(rules, policy?.rules ?? []) : []).map((l, x) => (
              <span key={x} className="block">
                The copies in {pools.find((p) => p.id === l.pool)?.name ?? "that pool"} are locked for {plural(l.days, "day")}. One that is locked today cannot be deleted before {dayHere(new Date(Date.now() + l.days * 86_400_000).toISOString())}.
              </span>
            ))}
            <span className="block">Nobody can take this back, you and PixelRoll included, and deleting this policy does not end it. The space has to be paid for until then, for photos you delete too.</span>
          </span>
        }
        confirmLabel="Lock them"
        onConfirm={() => (rules ? store(rules) : undefined)}
      />
      {policy && <ConfirmDialog open={asking} onOpenChange={setAsking} title="Delete this policy?" description="No photo is moved or deleted. A policy that is in use cannot be deleted." resourceName={policy.name} confirmLabel="Delete" onConfirm={remove} />}
    </form>
  );
}

function RuleCard({ rule, i, last, wrong, pools, albums, people, onChange, onMove, onRemove }: { rule: RuleForm; i: number; last: boolean; wrong: Problems; pools: StoragePool[]; albums: PhotoAlbum[]; people: People; onChange: (patch: Partial<RuleForm>) => void; onMove: (by: 1 | -1) => void; onRemove: () => void }) {
  const at = (rest: string) => wrong[`${i}.${rest}`];
  const id = `rule-${i}`;
  const free = (Object.keys(FIELDS) as ConditionField[]).filter((f) => !rule.conditions.some((c) => c.field === f));
  const setCondition = (j: number, c: Condition) => onChange({ conditions: rule.conditions.map((x, y) => (y === j ? c : x)) });
  const start = (field: ConditionField): Condition => ({ field, value: FIELDS[field].start, ...(field === "size_gt" || field === "size_lt" ? { unit: "MB" as const } : {}) });
  const wanted = rule.copies.reduce((n, c) => n + (Number(c.count) || 0), 0);
  const more = [...Object.keys(rule.more), ...Object.keys(rule.moreMatch)];
  return (
    <Card role="group" aria-labelledby={`${id}-title`}>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-4">
        <CardTitle id={`${id}-title`} className="text-base">
          Rule {i + 1}
        </CardTitle>
        <div className="flex">
          <Button type="button" variant="ghost" size="icon" disabled={i === 0} aria-label={`Move rule ${i + 1} up`} onClick={() => onMove(-1)}>
            <ArrowUp aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon" disabled={last} aria-label={`Move rule ${i + 1} down`} onClick={() => onMove(1)}>
            <ArrowDown aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove rule ${i + 1}`} onClick={onRemove}>
            <X aria-hidden />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {wrong[String(i)] && <Notice tone="error">{wrong[String(i)]}</Notice>}
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-medium">Which photos</legend>
          {rule.conditions.length === 0 && <p className="text-sm text-muted-foreground">Every photo.</p>}
          {rule.conditions.map((c, j) => (
            <div key={j} className="flex flex-wrap items-start gap-2">
              <Select value={c.field} onValueChange={(v) => setCondition(j, start(v as ConditionField))}>
                <SelectTrigger className="w-full sm:w-56" aria-label={`Rule ${i + 1}, condition ${j + 1}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[c.field, ...free].map((f) => (
                    <SelectItem key={f} value={f}>
                      {FIELDS[f].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="min-w-0 flex-1 basis-40 space-y-1">
                <ConditionValue id={`${id}-c${j}`} c={c} label={`Rule ${i + 1}, ${FIELDS[c.field].label}`} error={at(`conditions.${j}`)} albums={albums} people={people} onChange={(x) => setCondition(j, x)} />
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove “${FIELDS[c.field].label}” from rule ${i + 1}`} onClick={() => onChange({ conditions: rule.conditions.filter((_, y) => y !== j) })}>
                <X aria-hidden />
              </Button>
            </div>
          ))}
          {free.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={() => onChange({ conditions: [...rule.conditions, start(free[0]!)] })}>
              <Plus aria-hidden /> {rule.conditions.length ? "And" : "Only some photos"}
            </Button>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-medium">Copies</legend>
          {at("copies") && <p className="text-xs font-medium text-destructive-text">{at("copies")}</p>}
          {rule.copies.length === 0 && <p className="text-sm text-muted-foreground">No whole copy, only the pieces below.</p>}
          {rule.copies.map((c, j) => {
            const [badCount, badPool] = [at(`copies.${j}.count`), at(`copies.${j}.pool`) ?? at(`copies.${j}`)];
            const set = (patch: Partial<typeof c>) => onChange({ copies: rule.copies.map((x, y) => (y === j ? { ...x, ...patch } : x)) });
            return (
              <div key={j} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Rule ${i + 1}, number of copies ${j + 1}`} aria-invalid={badCount ? true : undefined} aria-describedby={badCount || badPool ? `${id}-k${j}` : undefined} inputMode="numeric" autoComplete="off" className="w-16" value={c.count} onChange={(e) => set({ count: e.target.value })} />
                  <span className="text-sm">in</span>
                  <div className="min-w-0 flex-1 basis-40">
                    <Select value={c.pool} onValueChange={(pool) => set({ pool })}>
                      <SelectTrigger aria-label={`Rule ${i + 1}, pool ${j + 1}`} aria-invalid={badPool ? true : undefined}>
                        <SelectValue placeholder="Choose a pool" />
                      </SelectTrigger>
                      <SelectContent>
                        {!pools.some((p) => p.id === c.pool) && c.pool && <SelectItem value={c.pool}>A deleted pool</SelectItem>}
                        {pools.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {(rule.copies.length > 1 || rule.pieces) && (
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove copies ${j + 1} from rule ${i + 1}`} onClick={() => onChange({ copies: rule.copies.filter((_, y) => y !== j) })}>
                      <X aria-hidden />
                    </Button>
                  )}
                </div>
                {(badCount || badPool) && (
                  <p id={`${id}-k${j}`} className="text-xs font-medium text-destructive-text">
                    {[badCount, badPool].filter(Boolean).join(" ")}
                  </p>
                )}
              </div>
            );
          })}
          <Button type="button" variant="outline" size="sm" disabled={rule.copies.length >= 10} onClick={() => onChange({ copies: [...rule.copies, { pool: pools.find((p) => !rule.copies.some((c) => c.pool === p.id))?.id ?? pools[0]?.id ?? "", count: "1" }] })}>
            <Plus aria-hidden /> {rule.copies.length ? "And in another pool" : "A whole copy too"}
          </Button>
        </fieldset>

        {(wanted > 1 || rule.spread) && (
          <Field id={`${id}-spread`} label="Keep the copies at" hint={SPREAD_LABEL[rule.spread ?? "provider"].help}>
            {(p) => (
              <Select value={rule.spread ?? "provider"} onValueChange={(v) => onChange({ spread: v as RuleForm["spread"] })}>
                <SelectTrigger {...p} className="sm:w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(SPREAD_LABEL) as (keyof typeof SPREAD_LABEL)[]).map((s) => (
                    <SelectItem key={s} value={s}>
                      {SPREAD_LABEL[s].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        )}
        <RuleProtection rule={rule} i={i} pools={pools} wrong={at} onChange={onChange} />
        {more.length > 0 && <Notice>This rule also has settings that can only be changed through the API: {more.join(", ")}. They are kept as they are.</Notice>}
      </CardContent>
    </Card>
  );
}

function ConditionValue({ id, c, label, error, albums, people, onChange }: { id: string; c: Condition; label: string; error: string | undefined; albums: PhotoAlbum[]; people: People; onChange: (c: Condition) => void }) {
  const bad = error ? { "aria-invalid": true as const, "aria-describedby": `${id}-error` } : {};
  const choose = (options: [string, string][], placeholder?: string) => (
    <Select value={c.value} onValueChange={(value) => onChange({ ...c, value })}>
      <SelectTrigger aria-label={label} {...bad}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map(([value, text]) => (
          <SelectItem key={value} value={value}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  /** One this person cannot see is kept, and said to be so. */
  const withUnknown = (options: [string, string][], text: string): [string, string][] => (c.value && !options.some(([v]) => v === c.value) ? [[c.value, text], ...options] : options);
  let input: React.ReactNode;
  if (c.field === "kind") input = choose(Object.entries(KINDS));
  else if (c.field === "favourite") input = choose([["true", "Yes"], ["false", "No"]]);
  else if (c.field === "album") input = choose(withUnknown(albums.map((a) => [a.id, a.name]), "An album you cannot see"), albums.length ? "Choose an album" : "You have no albums yet");
  else if (c.field === "owner") input = choose(withUnknown((people.everyone ?? []).map((p) => [p.id, p.id === people.me?.id ? `${p.name} (you)` : p.name]), "Somebody who left"), "Choose a person");
  else {
    const size = c.field === "size_gt" || c.field === "size_lt";
    input = (
      <div className="flex gap-2">
        <Input aria-label={label} {...bad} autoComplete="off" inputMode={c.field === "mime" ? "text" : "decimal"} className={cn(c.field !== "mime" && "w-28")} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} />
        {size && (
          <Select value={c.unit ?? "MB"} onValueChange={(unit) => onChange({ ...c, unit: unit as Unit })}>
            <SelectTrigger className="w-24" aria-label={`${label}, unit`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["B", "KB", "MB", "GB"] as const).map((u) => (
                <SelectItem key={u} value={u}>
                  {u}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
    );
  }
  return (
    <>
      {input}
      {error && (
        <p id={`${id}-error`} className="text-xs font-medium text-destructive-text">
          {error}
        </p>
      )}
    </>
  );
}

/** The same rules as the API has them, to copy into a script. */
function Json({ rules }: { rules: PolicyRule[] }) {
  const text = JSON.stringify({ rules }, null, 2);
  return (
    <details className="rounded-md border text-sm">
      <summary className="cursor-pointer rounded-md px-4 py-3 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">The same as JSON</summary>
      <div className="space-y-2 border-t p-4">
        <CopyButton value={text} />
        <pre tabIndex={0} aria-label="Rules as JSON" data-testid="policy-json" className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {text}
        </pre>
      </div>
    </details>
  );
}
