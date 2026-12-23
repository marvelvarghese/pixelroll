"use client";

import * as React from "react";
import type { StoragePool } from "@saas/contracts/placement";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ChoiceCards, Field } from "./page-parts";
import type { LockMode, RuleForm } from "./policy";

const MODES: { value: LockMode; label: string; help: string }[] = [
  { value: "governance", label: "Can be taken off", help: "By an account at the service that has a special permission. PixelRoll does not have it." },
  { value: "compliance", label: "Nobody can take it off", help: "Not you, not PixelRoll, not the service, whatever happens. Only waiting ends it." },
];

/** A rule's locks and pieces: off unless somebody turns them on, and each says what it costs. */
export function RuleProtection({ rule, i, pools, wrong, onChange }: { rule: RuleForm; i: number; pools: StoragePool[]; wrong: (rest: string) => string | undefined; onChange: (patch: Partial<RuleForm>) => void }) {
  const id = `rule-${i}`;
  const { lock, pieces } = rule;
  const mine = pools.filter((p) => rule.copies.some((c) => c.pool === p.id));
  const [k, m] = [Number(pieces?.k), Number(pieces?.m)];
  const good = Number.isInteger(k) && Number.isInteger(m) && k >= 2 && m >= 1;
  return (
    <fieldset className="space-y-5">
      <legend className="mb-2 text-sm font-medium">Extra protection</legend>

      <Option id={`${id}-lock`} on={lock !== null} label="Lock a copy against deletion" help="Its storage refuses to delete it for so many days, whoever asks. It needs a bucket that was made with Object Lock; Cloudflare R2 has none." onToggle={(on) => onChange({ lock: on ? { pool: rule.copies[0]?.pool ?? "", days: "30", mode: "governance" } : null })}>
        {lock && (
          <div className="space-y-4">
            {wrong("lock") && <p className="text-xs font-medium text-destructive-text">{wrong("lock")}</p>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id={`${id}-lock-pool`} label="The copy in" error={wrong("lock.pool")}>
                {(p) => <Pools {...p} value={lock.pool} pools={mine} onChange={(pool) => onChange({ lock: { ...lock, pool } })} />}
              </Field>
              <Field id={`${id}-lock-days`} label="For how many days" error={wrong("lock.days")} hint="From when each copy is locked.">
                {(p) => <Input {...p} inputMode="numeric" autoComplete="off" className="max-w-28" value={lock.days} onChange={(e) => onChange({ lock: { ...lock, days: e.target.value } })} />}
              </Field>
            </div>
            <ChoiceCards legend="Who can take the lock off" name={`${id}-lock-mode`} value={lock.mode} onChange={(mode) => onChange({ lock: { ...lock, mode } })} choices={MODES} />
            <p className="text-sm text-muted-foreground">Until the days are over the copy takes up space that has to be paid for, also when you delete the photo or stop using PixelRoll. Photos you have already are locked too.</p>
            {lock.mode === "compliance" && <p className="text-sm text-muted-foreground">So are photos that fit the rule later, and nobody is asked then: those put in an album it names, marked as a favourite, or old enough with time. While this policy is used for every library, it also holds for libraries made later.</p>}
          </div>
        )}
      </Option>

      <Option id={`${id}-pieces`} on={pieces !== null} label="Keep photos in pieces" help="Takes less space than whole copies, over many services at once." onToggle={(on) => onChange({ pieces: on ? { pool: rule.copies[0]?.pool ?? pools[0]?.id ?? "", k: "4", m: "2" } : null, ...(!on && rule.copies.length === 0 ? { copies: [{ pool: pieces?.pool ?? "", count: "1" }] } : {}) })}>
        {pieces && (
          <div className="space-y-4">
            {wrong("erasure") && <p className="text-xs font-medium text-destructive-text">{wrong("erasure")}</p>}
            <Field id={`${id}-pieces-pool`} label="Pieces go to" error={wrong("erasure.pool")}>
              {(p) => <Pools {...p} value={pieces.pool} pools={pools} onChange={(pool) => onChange({ pieces: { ...pieces, pool } })} />}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id={`${id}-pieces-k`} label="Pieces that give a photo back" error={wrong("erasure.k")}>
                {(p) => <Input {...p} inputMode="numeric" autoComplete="off" className="max-w-28" value={pieces.k} onChange={(e) => onChange({ pieces: { ...pieces, k: e.target.value } })} />}
              </Field>
              <Field id={`${id}-pieces-m`} label="Pieces that may be lost" error={wrong("erasure.m")}>
                {(p) => <Input {...p} inputMode="numeric" autoComplete="off" className="max-w-28" value={pieces.m} onChange={(e) => onChange({ pieces: { ...pieces, m: e.target.value } })} />}
              </Field>
            </div>
            <p className="text-sm text-muted-foreground">
              {good && `That is ${k + m} pieces, each on a connection of its own, and ${Number(((k + m) / k).toFixed(2))} times the photo’s size in all. `}
              A piece cannot be opened in the service’s own app: only PixelRoll, or the script that comes with it, puts them together. Files over 2 GB are kept as two whole copies.
            </p>
          </div>
        )}
      </Option>
    </fieldset>
  );
}

function Option({ id, on, label, help, onToggle, children }: { id: string; on: boolean; label: string; help: string; onToggle: (on: boolean) => void; children: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <Switch id={id} aria-labelledby={`${id}-label`} aria-describedby={`${id}-help`} checked={on} onCheckedChange={onToggle} className="mt-0.5" />
        <div>
          <label id={`${id}-label`} htmlFor={id} className="text-sm font-medium">
            {label}
          </label>
          <p id={`${id}-help`} className="text-sm text-muted-foreground">
            {help}
          </p>
        </div>
      </div>
      {on && <div className="border-l-2 pl-4">{children}</div>}
    </div>
  );
}

function Pools({ value, pools, onChange, ...p }: { id: string; value: string; pools: StoragePool[]; onChange: (id: string) => void }) {
  return (
    <Select value={pools.some((x) => x.id === value) ? value : ""} onValueChange={onChange}>
      <SelectTrigger {...p}>
        <SelectValue placeholder="Choose a pool" />
      </SelectTrigger>
      <SelectContent>
        {pools.map((x) => (
          <SelectItem key={x.id} value={x.id}>
            {x.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
