"use client";

import * as React from "react";
import { Smartphone } from "lucide-react";
import type { SignedInDevice } from "@saas/contracts/auth";
import { formatRelativeTime } from "@/components/audit/audit-log";
import { LoadError } from "@/components/photos/page-parts";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";

/** The phones that are signed in, each with a way to end it. Nothing where there is none. */
export function Phones() {
  const { client } = useSession();
  const { toast } = useToast();
  const phones = useApiQuery(qk.phones(), () => wrap(() => client.auth.devices()));
  const [ending, setEnding] = React.useState<SignedInDevice | null>(null);

  const end = async (d: SignedInDevice) => {
    const r = await wrap(() => client.auth.endDevice(d.id));
    // Ended by somebody else meanwhile is ended as well.
    if (r.ok || r.error.code === "not_found") toast({ kind: "success", title: `${d.name} is signed out` });
    else toast({ kind: "error", title: `${d.name} is still signed in`, description: "That did not work. Try again." });
    phones.reload();
  };

  if (phones.error && !phones.data) return <LoadError what="your phones" error={phones.error} onRetry={phones.reload} />;
  if (!phones.data?.length) return null;
  return (
    <section aria-labelledby="phones" className="space-y-3">
      <h2 id="phones" className="text-xl font-semibold tracking-tight">Phones</h2>
      <ul className="divide-y border-y">
        {phones.data.map((d) => (
          <li key={d.id} className="flex items-center gap-3 py-3">
            <Smartphone className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{d.name}</p>
              <p className="text-sm text-muted-foreground" title={new Date(d.lastUsedAt).toLocaleString()}>
                Last used {formatRelativeTime(d.lastUsedAt)}
              </p>
            </div>
            <Button variant="outline" onClick={() => setEnding(d)} aria-label={`Sign out ${d.name}`}>
              Sign out
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(on) => !on && setEnding(null)}
        title={`Sign out ${ending?.name ?? ""}?`}
        description="Its backup stops until somebody signs in on it again. The photos on it stay."
        confirmLabel="Sign out"
        onConfirm={async () => {
          if (ending) await end(ending);
        }}
      />
    </section>
  );
}
