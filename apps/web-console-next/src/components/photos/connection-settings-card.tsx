"use client";

import * as React from "react";
import type { StorageConnectionDetail, UpdateConnectionInput } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "./page-parts";
import { roleChange } from "./storage";
import { MODE_LABEL, ROLE_HELP, ROLE_LABEL, TIER_LABEL, settingsOf, settingsPatch, type SettingsForm } from "./photos";

const PRIORITIES = Object.fromEntries([9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => [String(n), n === 9 ? "9, used first" : n === 5 ? "5, normal" : n === 1 ? "1, used last" : String(n)]));

export function ConnectionSettingsCard({ connection, busy, onSave }: { connection: StorageConnectionDetail; busy: boolean; onSave: (patch: UpdateConnectionInput) => Promise<void> }) {
  const [form, setForm] = React.useState<SettingsForm>(() => settingsOf(connection));
  const [wrong, setWrong] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  // What was saved, or changed elsewhere, is what the form starts from; a fresh
  // reading that says the same leaves what is being typed alone.
  const saved = JSON.stringify(settingsOf(connection));
  React.useEffect(() => setForm(JSON.parse(saved) as SettingsForm), [saved]);
  const made = settingsPatch(connection, form);
  const unchanged = "patch" in made && Object.keys(made.patch).length === 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ("problems" in made) return setWrong(made.problems.join(" "));
    setWrong(null);
    // Another role copies, or gives up, every photo here: that is asked first.
    if (roleChange(connection, form.role)) return setAsking(true);
    await onSave(made.patch);
  };

  const choice = <K extends "role" | "mode" | "tier" | "priority">(key: K, label: string, options: Record<string, string>, help: string) => (
    <div className="space-y-1">
      <Label htmlFor={`set-${key}`}>{label}</Label>
      <Select value={form[key]} onValueChange={(v) => setForm({ ...form, [key]: v })}>
        <SelectTrigger id={`set-${key}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(options).map(([value, text]) => (
            <SelectItem key={value} value={value}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{help}</p>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Settings</CardTitle>
        <CardDescription>What it is used for, and how much of it.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1">
            <Label htmlFor="set-label">Name</Label>
            <Input id="set-label" autoComplete="off" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="set-cap">Space limit in GB</Label>
            <Input id="set-cap" inputMode="decimal" autoComplete="off" placeholder="No limit" value={form.capGb} onChange={(e) => setForm({ ...form, capGb: e.target.value })} />
            <p className="text-xs text-muted-foreground">PixelRoll stops adding photos here once it has used this much.</p>
          </div>
          {choice("role", "Use as", ROLE_LABEL, ROLE_HELP[form.role])}
          {choice("priority", "Priority", PRIORITIES, "Between connections with the same role, a higher one gets more of the photos.")}
          {choice("mode", "PixelRoll may", MODE_LABEL, form.mode === "ro" || form.mode === "import" ? "No new photos are stored here." : "New photos can be stored here.")}
          {choice("tier", "Kind of storage", TIER_LABEL, "How quickly files can be read back from it.")}
          <div className="space-y-1">
            <Label htmlFor="set-location">Where it is</Label>
            <Input id="set-location" autoComplete="off" maxLength={100} placeholder="Home, Frankfurt, …" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
            <p className="text-xs text-muted-foreground">For your own overview, and for policies that keep copies in different places.</p>
          </div>
          {wrong && <Notice tone="error">{wrong}</Notice>}
          <Button type="submit" disabled={busy || unchanged}>
            Save
          </Button>
        </form>
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={`Use it as ${form.role === "primary" ? "a primary" : `a ${form.role}`}?`}
          description={roleChange(connection, form.role)}
          resourceName={connection.label}
          confirmLabel="Change it"
          destructive={form.role === "spare"}
          onConfirm={async () => void ("patch" in made && (await onSave(made.patch)))}
        />
      </CardContent>
    </Card>
  );
}
