"use client";

import * as React from "react";
import Link from "next/link";
import type { ImmichServer } from "@saas/sdk";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { More } from "./page-parts";
import { appConfig } from "@/lib/app-config";
import { CopyButton } from "@/components/ui/copy-button";
import { appSteps, qrModules, qrPath } from "./immich";

/** How to point the Immich app at a server. */
export function ImmichConnectCard({ server, slug }: { server: ImmichServer; slug: string }) {
  const modules = React.useMemo(() => qrModules(server.url), [server.url]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect the app</CardTitle>
        <CardDescription>For Immich app {server.appVersion}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1">
          <h3 className="text-sm font-medium">Server address</h3>
          <div className="flex items-center gap-2">
            <code className="min-w-0 break-all rounded bg-muted px-2 py-1 text-sm">{server.url}</code>
            <CopyButton value={server.url} />
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-6">
          <svg viewBox={`-2 -2 ${modules.length + 4} ${modules.length + 4}`} className="h-40 w-40 shrink-0 rounded bg-white" role="img" aria-label={`QR code for ${server.url}`}>
            <path d={qrPath(modules)} fill="#000" shapeRendering="crispEdges" />
          </svg>
          <div className="min-w-0 flex-1 basis-56 space-y-3 text-sm">
            <p>In the Immich app, enter this address and sign in with {appConfig().productName}.</p>
            <p>After signing out, enter the whole address again.</p>
            <p>
              The app sends files of up to 95 MB. Upload larger videos in{" "}
              <Link className="underline underline-offset-4" href={`/orgs/${slug}/photos`}>
                Photos
              </Link>
              .
            </p>
            <More>
              <ol className="list-decimal space-y-1 break-words pl-5">
                {appSteps(server.url, server.appVersion).map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
            </More>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
