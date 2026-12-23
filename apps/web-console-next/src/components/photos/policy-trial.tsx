"use client";

import * as React from "react";
import Link from "next/link";
import type { StorageConnection } from "@saas/contracts/photos";
import type { PlannedAsset, PolicyDryRun, PolicyRule, UnplacedReason } from "@saas/contracts/placement";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Notice } from "./page-parts";
import { PhotoImage } from "./photo-image";
import { warningText } from "./policy";
import { photosErrorMessage } from "./photos";
import { plural, REPAIR_REASONS } from "./storage";

const SHOWN = 12;

/** Where the newest photos would go by the rules as they are typed, without moving any. */
export function PolicyTrial({ orgId, slug, through, rules, connections }: { orgId: string; slug: string; through: string | null; rules: PolicyRule[] | null; connections: StorageConnection[] }) {
  const { client } = useSession();
  const [result, setResult] = React.useState<PolicyDryRun | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [all, setAll] = React.useState(false);
  const [again, setAgain] = React.useState(0);
  const text = rules && JSON.stringify(rules);

  React.useEffect(() => {
    if (!through || !text) return;
    let alive = true;
    setBusy(true);
    const timer = setTimeout(
      () =>
        void wrap(() => client.storagePlacement.dryRun(orgId, through, { rules: JSON.parse(text) as PolicyRule[] })).then((r) => {
          if (!alive) return;
          setBusy(false);
          if (r.ok) setResult(r.data);
          setError(r.ok ? null : r.error.code === "policy_invalid" ? "The rules cannot be tried as they are. Save to see what needs fixing." : photosErrorMessage(r.error.code, "The rules could not be tried."));
        }),
      600,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [client, orgId, through, text, again]);

  const label = (id: string) => connections.find((c) => c.id === id)?.label ?? "a removed connection";
  const most = result ? Math.max(1, ...Object.values(result.byConnection)) : 1;

  return (
    <Card className="xl:sticky xl:top-20">
      <CardHeader>
        <CardTitle>What it would do</CardTitle>
        <CardDescription>Your newest photos, as if they were added now. Nothing is moved.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5" aria-busy={busy}>
        {!through ? (
          <p className="text-sm text-muted-foreground">Save this policy once, and what it does to your newest photos shows here.</p>
        ) : !text ? (
          <p className="text-sm text-muted-foreground">Finish the rules to see where photos would go.</p>
        ) : error ? (
          <Notice
            tone="error"
            action={
              <Button type="button" variant="outline" size="sm" onClick={() => setAgain(again + 1)}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        ) : !result ? (
          <Skeleton className="h-40" />
        ) : result.assets.length === 0 ? (
          <p className="text-sm text-muted-foreground">You have no photos yet to try it on.</p>
        ) : (
          <div className={busy ? "space-y-5 opacity-60" : "space-y-5"}>
            <p className="text-sm" role="status">
              {summary(result)}
            </p>
            {result.warnings.map((w) => (
              <Notice key={w.at + w.problem} tone="warning">
                {warningText(w)}
              </Notice>
            ))}
            <ul className="space-y-2 text-sm" aria-label="Copies for each connection">
              {Object.entries(result.byConnection)
                .sort((a, b) => b[1] - a[1])
                .map(([id, n]) => (
                  <li key={id} className="space-y-1">
                    <div className="flex justify-between gap-3">
                      <span className="min-w-0 break-words">{label(id)}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{plural(n, "copy", "copies")}</span>
                    </div>
                    <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary" style={{ width: `${(n / most) * 100}%` }} />
                    </div>
                  </li>
                ))}
            </ul>
            <ul className="space-y-2" aria-label="Newest photos and where they would go">
              {result.assets.slice(0, all ? undefined : SHOWN).map((a) => (
                <li key={a.assetId} className="flex items-center gap-3 text-sm">
                  <Link href={`/orgs/${slug}/photos?photo=${a.assetId}`} className="shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <PhotoImage orgId={orgId} assetId={a.assetId} alt="Photo" className="h-10 w-10 rounded" />
                  </Link>
                  <div className="min-w-0 flex-1">
                    <p className="break-words">{a.targets.length ? a.targets.map(label).join(", ") : "Nowhere"}</p>
                    <p className="text-xs text-muted-foreground">
                      {a.rule === null ? "No rule: by role" : `Rule ${a.rule + 1}`}
                      {why(a)}
                    </p>
                  </div>
                  {a.underReplicated && <Badge variant="warning">{a.targets.length} of {a.wanted}</Badge>}
                </li>
              ))}
            </ul>
            {!all && result.assets.length > SHOWN && (
              <Button type="button" variant="outline" size="sm" onClick={() => setAll(true)}>
                Show all {result.assets.length}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function summary(r: PolicyDryRun): string {
  const n = r.assets.length;
  const short = r.underReplicated ? ` ${plural(r.underReplicated, "photo")} would lack a copy.` : ` ${n === 1 ? "It would have all its copies" : "All would have their copies"}.`;
  const spilled = r.spilled ? ` ${plural(r.spilled, "copy", "copies")} would go to a spare, because their own storage is full.` : "";
  return `Tried on ${plural(n, "photo")}.${short}${spilled}`;
}

function why(a: PlannedAsset): string {
  const reasons = [...new Set(a.reasons ?? [])].map((r: UnplacedReason) => REPAIR_REASONS[r].label.toLowerCase());
  if (a.sharedDomain) reasons.push("two copies share a service");
  return reasons.length ? ` · ${reasons.join(", ")}` : "";
}
