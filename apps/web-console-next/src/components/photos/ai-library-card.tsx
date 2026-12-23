"use client";

import * as React from "react";
import { AI_TASKS, type AiConnection, type AiLibrarySettings, type AiTask } from "@saas/contracts/photos-ai";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { TASK_HELP, TASK_LABEL, aiErrorMessage, consentText, newPlaces, progressText, worksFor } from "./ai";

const OFF = "off";
const NONE = "none";
/** Tasks with somewhere to keep what they find. */
const TASKS: AiTask[] = AI_TASKS.filter((t) => t !== "faces");

/** What one library uses AI for: a model per task with one to fall back on, and the consent to send previews there. */
export function AiLibraryCard({ orgId, library, connections, onSay }: { orgId: string; library: PhotosLibrary; connections: AiConnection[]; onSay: (v: { error?: string; notice?: string }) => void }) {
  const { client } = useSession();
  const [saved, setSaved] = React.useState<AiLibrarySettings | null>(null);
  const [routes, setRoutes] = React.useState<AiLibrarySettings["routes"]>({});
  const [asking, setAsking] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    const r = await wrap(() => client.photosAi.settings(orgId, library.id));
    if (!r.ok) return onSay({ error: aiErrorMessage(r.error) });
    setSaved(r.data);
    return r.data;
  }, [client, orgId, library.id, onSay]);

  React.useEffect(() => {
    void load().then((s) => s && setRoutes(s.optedIn ? s.routes : {}));
  }, [load, connections]);

  // While photos wait, the counts move.
  const waiting = saved ? Object.values(saved.progress).some((p) => p.queued > 0) : false;
  React.useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [waiting, load]);

  if (!saved) return <Skeleton className="h-40 w-full" />;

  const kept = saved.optedIn ? saved.routes : {};
  const changed = JSON.stringify(TASKS.map((t) => routes[t] ?? [])) !== JSON.stringify(TASKS.map((t) => kept[t] ?? []));
  const places = newPlaces(routes, saved.consents, connections);
  const choose = (t: AiTask, at: 0 | 1, id: string) => {
    const now = [...(routes[t] ?? [])];
    if (at === 0) setRoutes({ ...routes, [t]: id === OFF ? [] : [id, ...now.slice(1).filter((x) => x !== id)] });
    else setRoutes({ ...routes, [t]: id === NONE ? now.slice(0, 1) : [now[0]!, id] });
  };

  const save = async () => {
    setBusy(true);
    const used = [...new Set(Object.values(routes).flat())];
    const r = await wrap(() => client.photosAi.saveSettings(orgId, library.id, { optedIn: used.length > 0, routes, acknowledged: used, scope: "new" }));
    setBusy(false);
    if (!r.ok) return onSay({ error: aiErrorMessage(r.error) });
    setSaved(r.data);
    onSay({ notice: used.length ? "Saved. Photos added from now on are included; use “Run on all photos” for the ones already here." : "AI is off for this library." });
  };

  const run = async (scope: "missing" | "all") => {
    setBusy(true);
    const r = await wrap(() => client.photosAi.reindex(orgId, library.id, { scope }));
    setBusy(false);
    if (!r.ok) return onSay({ error: aiErrorMessage(r.error) });
    const n = Object.values(r.data.queued).reduce((a, b) => a + b, 0);
    onSay({ notice: n ? `${n.toLocaleString("en-US")} ${n === 1 ? "task is" : "tasks are"} waiting to run.` : "Every photo is done already." });
    await load();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{library.name}: what AI is used for</CardTitle>
        <CardDescription>Everything is off until you choose a model for it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {TASKS.map((t) => {
          const able = connections.filter((c) => worksFor(c).includes(t) || (routes[t] ?? []).includes(c.id));
          const [first, second] = routes[t] ?? [];
          return (
            <div key={t} className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-start">
              <div>
                <div className="font-medium">{TASK_LABEL[t]}</div>
                <p className="text-sm text-muted-foreground">{TASK_HELP[t]}</p>
                {kept[t]?.length ? <p className="text-xs text-muted-foreground">{progressText(saved.progress[t])}</p> : null}
              </div>
              {able.length === 0 ? (
                <p className="text-sm text-muted-foreground">No connected model does this.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <div className="space-y-1">
                    <Label htmlFor={`${library.id}-${t}-1`}>Model</Label>
                    <Select value={first ?? OFF} onValueChange={(v) => choose(t, 0, v)}>
                      <SelectTrigger id={`${library.id}-${t}-1`} className="w-48">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={OFF}>Off</SelectItem>
                        {able.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {first && able.length > 1 && (
                    <div className="space-y-1">
                      <Label htmlFor={`${library.id}-${t}-2`}>If it fails</Label>
                      <Select value={second ?? NONE} onValueChange={(v) => choose(t, 1, v)}>
                        <SelectTrigger id={`${library.id}-${t}-2`} className="w-48">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE}>Wait for it</SelectItem>
                          {able
                            .filter((c) => c.id !== first)
                            .map((c) => (
                              <SelectItem key={c.id} value={c.id}>
                                {c.label}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !changed} onClick={() => (places.length ? setAsking(true) : void save())}>
            Save
          </Button>
          {saved.optedIn && !changed && (
            <Button variant="outline" disabled={busy} onClick={() => void run("missing")}>
              Run on all photos
            </Button>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Send previews of ${library.name}?`}
        description={consentText(places)}
        confirmLabel="Agree and save"
        destructive={false}
        onConfirm={save}
      />
    </Card>
  );
}
