"use client";

import * as React from "react";
import { Smartphone } from "lucide-react";
import type { ImmichServer } from "@saas/sdk";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { readAuthorizeRequest } from "@/components/photos/immich";

// "Login with OAuth" from the Immich app (PX-19): the gateway sends the
// browser here; the signed-in user confirms, and the page hands a one-time
// code back to the app at app.immich:///oauth-callback.

export default function ImmichAuthorizePage() {
  const { client } = useSession();
  const [req] = React.useState(() => (typeof window === "undefined" ? null : readAuthorizeRequest(window.location.search)));
  const [found, setFound] = React.useState<{ orgId: string; server: ImmichServer } | null | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!req) return setFound(null);
    void (async () => {
      const orgs = await wrap(async () => (await client.organizations.list()).organizations);
      if (!orgs.ok) return setFound(null);
      for (const o of orgs.data) {
        const list = await wrap(() => client.immichServers.list(o.id));
        const s = list.ok ? list.data.find((x) => x.slug === req.server) : undefined;
        if (s) return setFound({ orgId: o.id, server: s });
      }
      setFound(null);
    })();
  }, [client, req]);

  const approve = async () => {
    if (!req || !found) return;
    setBusy(true);
    const input: { redirectUri: string; state?: string; codeChallenge?: string } = { redirectUri: req.redirectUri };
    if (req.state) input.state = req.state;
    if (req.codeChallenge) input.codeChallenge = req.codeChallenge;
    const r = await wrap(() => client.immichServers.approveOAuth(found.orgId, found.server.id, input));
    setBusy(false);
    if (r.ok) window.location.href = r.data.redirect;
    else setError(r.error.message);
  };

  return (
    <div className="mx-auto max-w-md py-10">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="h-5 w-5" /> Sign in to the Immich app
          </CardTitle>
          <CardDescription>
            {found === undefined
              ? "Finding the server…"
              : found
                ? `The Immich app is asking to sign in to “${found.server.name}” as you.`
                : "This sign-in link is not for a server in your workspaces. Start again from the app."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {found === undefined && <Skeleton className="h-9 w-32" />}
          {error && <p role="alert" className="text-sm text-destructive-text">{error}</p>}
          {found && (
            <Button onClick={() => void approve()} disabled={busy}>
              {busy ? "Opening the app…" : "Continue to the app"}
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
