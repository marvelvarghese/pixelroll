"use client";

import * as React from "react";
import type { AiProviderManifest } from "@saas/contracts/photos-ai";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { EMPTY_AI_FORM, KIND_LABEL, TASK_LABEL, aiErrorMessage, aiRequest, fieldValue, visibleFields, worksFor, type AiForm } from "./ai";

type Say = (v: { error?: string; notice?: string }) => void;

/** "Connect a model": a form built from the provider's manifest. */
export function AiConnectCard({ orgId, providers, onSay, onConnected }: { orgId: string; providers: AiProviderManifest[]; onSay: Say; onConnected: () => Promise<void> }) {
  const { client } = useSession();
  const [provider, setProvider] = React.useState("");
  const [form, setForm] = React.useState<AiForm>(EMPTY_AI_FORM);
  const [busy, setBusy] = React.useState(false);
  const m = providers.find((p) => p.id === provider) ?? providers[0];
  if (!m) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const made = aiRequest(m, form);
    if ("problems" in made) return onSay({ error: made.problems.join(" ") });
    setBusy(true);
    onSay({});
    const r = await wrap(() => client.photosAi.connect(orgId, { provider: m.id, ...(form.label.trim() ? { label: form.label.trim() } : {}), models: form.models, ...made }));
    setBusy(false);
    if (!r.ok) return onSay({ error: aiErrorMessage(r.error) });
    const can = worksFor(r.data).map((t) => TASK_LABEL[t].toLowerCase());
    onSay({ notice: can.length ? `${r.data.label} is connected and works for ${can.join(" and ")}.` : `${r.data.label} is saved, but it is still starting. Check it again in a few minutes.` });
    setForm(EMPTY_AI_FORM);
    await onConnected();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect a model</CardTitle>
        <CardDescription>PixelRoll tries it on two test pictures of its own before saving it.</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="max-w-xl space-y-3" onSubmit={(e) => void submit(e)}>
          <div className="space-y-1">
            <Label htmlFor="ai-provider">Provider</Label>
            <Select
              value={m.id}
              onValueChange={(v) => {
                setProvider(v);
                setForm(EMPTY_AI_FORM);
              }}
            >
              <SelectTrigger id="ai-provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.displayName} · {KIND_LABEL[p.kind]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{m.notes}</p>
          </div>
          {visibleFields(m, form.values).map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`ai-${f.key}`}>{f.label}</Label>
              {f.options ? (
                <Select value={fieldValue(f, form.values)} onValueChange={(v) => setForm({ ...form, values: { ...form.values, [f.key]: v } })}>
                  <SelectTrigger id={`ai-${f.key}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {f.options.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={`ai-${f.key}`}
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  placeholder={f.placeholder}
                  value={form.values[f.key] ?? ""}
                  onChange={(e) => setForm({ ...form, values: { ...form.values, [f.key]: e.target.value } })}
                />
              )}
              {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
            </div>
          ))}
          {m.tasks.map((t) => (
            <div key={t} className="space-y-1">
              <Label htmlFor={`ai-model-${t}`}>Model for {TASK_LABEL[t].toLowerCase()}</Label>
              <Input
                id={`ai-model-${t}`}
                autoComplete="off"
                list={`ai-models-${t}`}
                placeholder={m.models[t]?.default ?? ""}
                value={form.models[t] ?? ""}
                onChange={(e) => setForm({ ...form, models: { ...form.models, [t]: e.target.value } })}
              />
              <datalist id={`ai-models-${t}`}>
                {(m.models[t]?.suggestions ?? []).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
          ))}
          <div className="space-y-1">
            <Label htmlFor="ai-cap">Most calls a month</Label>
            <Input id="ai-cap" inputMode="numeric" autoComplete="off" placeholder="No limit" value={form.cap} onChange={(e) => setForm({ ...form, cap: e.target.value })} />
            <p className="text-xs text-muted-foreground">Each photo takes one call per task. Work past the limit waits for the next month.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ai-label">Name</Label>
            <Input id="ai-label" autoComplete="off" placeholder={m.displayName} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
          </div>
          <Button type="submit" disabled={busy}>
            {busy ? "Trying it…" : "Connect"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
