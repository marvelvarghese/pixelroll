"use client";

import * as React from "react";
import type { StorageConnection, StorageProviderManifest } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ROLE_HELP, ROLE_LABEL, emptyKeys, keysCredentials, type KeysForm } from "./photos";

/** "Add a …" for a provider whose credential is typed in, built from its manifest. */
export function KeysFormCard({
  manifest,
  role,
  busy,
  onProblems,
  onSubmit,
}: {
  manifest: StorageProviderManifest;
  role: StorageConnection["role"];
  busy: boolean;
  onProblems: (text: string) => void;
  /** Resolves true when the connection was made, and the form starts over. */
  onSubmit: (input: { label: string; role: StorageConnection["role"]; credentials: Record<string, string> }) => Promise<boolean>;
}) {
  const [form, setForm] = React.useState<KeysForm>(() => emptyKeys(manifest, role));
  React.useEffect(() => setForm((f) => ({ ...f, role })), [role]);
  const preset = manifest.presets.find((p) => p.id === form.preset);
  const id = (k: string) => `${manifest.id}-${k}`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const made = keysCredentials(manifest, form);
    if ("problems" in made) return onProblems(made.problems.join(" "));
    const ok = await onSubmit({ label: form.label.trim() || preset?.label || manifest.displayName, role: form.role, credentials: made.credentials });
    if (ok) setForm({ ...emptyKeys(manifest, role), preset: form.preset });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Add {/^[aeiou]/i.test(manifest.displayName) ? "an" : "a"} {manifest.displayName}
        </CardTitle>
        <CardDescription>{manifest.notes}</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-3" onSubmit={(e) => void submit(e)}>
          {manifest.presets.length > 0 && (
            <div className="space-y-1">
              <Label htmlFor={id("preset")}>Kind of server</Label>
              <Select value={form.preset} onValueChange={(v) => setForm({ ...form, preset: v, variables: {} })}>
                <SelectTrigger id={id("preset")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {manifest.presets.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {preset && <p className="text-xs text-muted-foreground">{preset.notes}</p>}
            </div>
          )}
          {preset?.variables.map((v) => (
            <div key={v.key} className="space-y-1">
              <Label htmlFor={id(`var-${v.key}`)}>{v.label}</Label>
              <Input
                id={id(`var-${v.key}`)}
                autoComplete="off"
                placeholder={v.placeholder}
                value={form.variables[v.key] ?? ""}
                onChange={(e) => setForm({ ...form, variables: { ...form.variables, [v.key]: e.target.value } })}
              />
            </div>
          ))}
          {manifest.fields
            // The first field is the address, which a preset with one of its own fills in.
            .filter((_f, i) => i > 0 || !preset?.endpoint)
            .map((f) => (
              <div key={f.key} className="space-y-1">
                <Label htmlFor={id(f.key)}>{f.label}</Label>
                <Input
                  id={id(f.key)}
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  placeholder={f.placeholder ?? ""}
                  value={form.values[f.key] ?? ""}
                  onChange={(e) => setForm({ ...form, values: { ...form.values, [f.key]: e.target.value } })}
                />
              </div>
            ))}
          <div className="space-y-1">
            <Label htmlFor={id("label")}>Name</Label>
            <Input id={id("label")} autoComplete="off" placeholder={preset?.label ?? manifest.displayName} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={id("role")}>Use as</Label>
            <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v as StorageConnection["role"] })}>
              <SelectTrigger id={id("role")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["primary", "backup", "spare"] as const).map((r) => (
                  <SelectItem key={r} value={r}>
                    {ROLE_LABEL[r]}: {ROLE_HELP[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "Checking…" : "Connect"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
