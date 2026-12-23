"use client";

import * as React from "react";
import { Activity, Pause, Play, Sparkles, Trash2 } from "lucide-react";
import { AI_TASKS, type AiConnection, type AiProviderManifest } from "@saas/contracts/photos-ai";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { TASK_LABEL, aiErrorMessage, connectionStatus, worksFor } from "./ai";

/** The models a workspace connected: what each can do, how much it is used, and whether it answers. */
export function AiConnectionsCard({
  orgId,
  connections,
  providers,
  onSay,
  onChange,
}: {
  orgId: string;
  connections: AiConnection[];
  providers: AiProviderManifest[];
  onSay: (v: { error?: string; notice?: string }) => void;
  onChange: () => Promise<void>;
}) {
  const { client } = useSession();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<AiConnection | null>(null);
  const name = (id: string) => providers.find((p) => p.id === id)?.displayName ?? id;

  const act = async (c: AiConnection, fn: () => Promise<AiConnection | { id: string }>, done: (r: AiConnection) => string | null) => {
    setBusy(c.id);
    onSay({});
    const r = await wrap(fn);
    setBusy(null);
    if (!r.ok) onSay({ error: aiErrorMessage(r.error) });
    else {
      const text = done(r.data as AiConnection);
      if (text) onSay({ notice: text });
    }
    await onChange();
  };

  const checked = (c: AiConnection): string => {
    const can = worksFor(c).map((t) => TASK_LABEL[t].toLowerCase());
    const not = AI_TASKS.flatMap((t) => (c.tasks[t]?.error ? [`${TASK_LABEL[t]}: ${c.tasks[t]!.error}`] : []));
    return [can.length ? `${c.label} works for ${can.join(" and ")}.` : `${c.label} did not pass its check.`, ...not.map((x) => `${x}.`)].join(" ");
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Models</CardTitle>
        <CardDescription>What each one passed when it was tried.</CardDescription>
      </CardHeader>
      <CardContent>
        {connections.length === 0 ? (
          <EmptyState icon={Sparkles} title="No model connected" description="Connect one below. Until then every AI feature stays off, here and in the Immich app." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Model</TableHead>
                <TableHead>Works for</TableHead>
                <TableHead>Calls this month</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {connections.map((c) => {
                const status = connectionStatus(c);
                return (
                  <TableRow key={c.id}>
                    <TableCell>
                      <div className="font-medium">{c.label}</div>
                      <div className="text-xs text-muted-foreground">
                        {name(c.provider)} · {c.sendsTo}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">
                      {worksFor(c).map((t) => (
                        <div key={t}>
                          {TASK_LABEL[t]} <span className="text-xs text-muted-foreground">{c.tasks[t]!.model}</span>
                        </div>
                      ))}
                      {worksFor(c).length === 0 && "Nothing yet"}
                    </TableCell>
                    <TableCell className="text-sm">
                      {c.callsThisMonth.toLocaleString("en-US")}
                      {c.monthlyCallCap !== null && ` of ${c.monthlyCallCap.toLocaleString("en-US")}`}
                    </TableCell>
                    <TableCell>
                      <Badge variant={status.tone}>{status.label}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Button variant="ghost" size="icon" aria-label={`Check ${c.label}`} disabled={busy !== null} onClick={() => void act(c, () => client.photosAi.check(orgId, c.id), checked)}>
                        <Activity className={busy === c.id ? "h-4 w-4 animate-pulse" : "h-4 w-4"} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={c.state === "paused" ? `Resume ${c.label}` : `Pause ${c.label}`}
                        disabled={busy !== null}
                        onClick={() => void act(c, () => client.photosAi.update(orgId, c.id, { state: c.state === "paused" ? "active" : "paused" }), () => null)}
                      >
                        {c.state === "paused" ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                      </Button>
                      <Button variant="ghost" size="icon" aria-label={`Remove ${c.label}`} disabled={busy !== null} onClick={() => setRemoving(c)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Remove this model?"
        description="PixelRoll erases its key and stops using it. What it already found stays in your library."
        resourceName={removing?.label}
        confirmLabel="Remove"
        onConfirm={() => (removing ? act(removing, () => client.photosAi.remove(orgId, removing.id), () => `${removing.label} is removed.`) : undefined)}
      />
    </Card>
  );
}
