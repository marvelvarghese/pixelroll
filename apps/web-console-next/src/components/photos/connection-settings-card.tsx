"use client";

import * as React from "react";
import type { StorageConnection, UpdateConnectionInput } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MODE_LABEL, ROLE_HELP, ROLE_LABEL, TIER_LABEL, settingsOf, settingsPatch, type SettingsForm } from "./photos";

const PRIORITIES = Object.fromEntries([9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => [String(n), n === 9 ? "9, used first" : n === 5 ? "5, normal" : n === 1 ? "1, used last" : String(n)]));

export function ConnectionSettingsCard({ connection, busy, onProblems, onSave }: { connection: StorageConnection; busy: boolean; onProblems: (text: string) => void; onSave: (patch: UpdateConnectionInput) => Promise<void> }) {
  const [form, setForm] = React.useState<SettingsForm>(() => settingsOf(connection));
  // What was saved, or changed elsewhere, is what the form starts from.
  React.useEffect(() => setForm(settingsOf(connection)), [connection]);
  const made = settingsPatch(connection, form);
  const unchanged = "patch" in made && Object.keys(made.patch).length === 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ("problems" in made) return onProblems(made.problems.join(" "));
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
        <CardDescription>They apply to new photos. Photos already on this connection stay where they are.</CardDescription>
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
            <p className="text-xs text-muted-foreground">A note for telling places apart. For now copies are spread by provider, not by place.</p>
          </div>
          <Button type="submit" disabled={busy || unchanged}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
