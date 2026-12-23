"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronRight, Smartphone, Terminal, type LucideIcon } from "lucide-react";
import { OrgScope } from "@/components/shell/org-scope";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadError, PageHeader } from "@/components/photos/page-parts";
import { usePhotosQuery } from "@/components/photos/storage-data";
import { plural } from "@/components/photos/storage";
import { useSession } from "@/lib/session";

/** What works with PixelRoll besides this console. Each add-on has pages of its own; this one leads to them. */
export default function AppsPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const { client } = useSession();
  const servers = usePhotosQuery(orgId, ["apps", "immich"], () => client.immichServers.list(orgId));
  const active = servers.data?.filter((s) => s.state === "active").length ?? 0;
  const state = servers.data ? (servers.data.length === 0 ? null : active ? { tone: "success" as const, text: `${plural(active, "server")} active` } : { tone: "secondary" as const, text: "Paused" }) : null;
  return (
    <div className="space-y-6">
      <PageHeader title="Apps" description="Other ways to use the photos you keep with PixelRoll. An app never holds the only copy: your photos stay on your storage." />
      {servers.error && <LoadError what="your Immich servers" error={servers.error} onRetry={servers.reload} stale={servers.data !== null} />}
      <ul className="grid gap-4 lg:grid-cols-2">
        <App icon={Smartphone} title="Immich servers" href={`/orgs/${slug}/immich`} badge={servers.loading ? <Skeleton className="h-5 w-24" /> : state && <Badge variant={state.tone}>{state.text}</Badge>}>
          Back up your phone and look at your photos with the official Immich app. You make a server here, and the app connects to its address.
        </App>
        <App icon={Terminal} title="Command line" href="https://github.com/marvelvarghese/pixelroll/tree/main/packages/cli">
          Upload folders, search and restore from a terminal or a script. For now you build it from the source.
        </App>
      </ul>
      <p className="text-sm text-muted-foreground">PixelRoll is not made by, or connected to, the Immich project.</p>
    </div>
  );
}

function App({ icon: Icon, title, href, badge, children }: { icon: LucideIcon; title: string; href: string; badge?: React.ReactNode; children: React.ReactNode }) {
  const away = href.startsWith("http");
  const link = "font-semibold after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring";
  return (
    <li className="relative flex gap-4 rounded-xl border bg-card p-6 shadow-sm transition-colors hover:bg-accent/40">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Icon className="h-5 w-5" aria-hidden />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2>
            {away ? (
              <a className={link} href={href} target="_blank" rel="noreferrer">
                {title}
                <span className="sr-only"> (opens another site)</span>
              </a>
            ) : (
              <Link className={link} href={href}>
                {title}
              </Link>
            )}
          </h2>
          {badge}
        </div>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
      <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </li>
  );
}
