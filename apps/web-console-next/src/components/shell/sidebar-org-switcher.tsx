"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { ChevronsUpDown, Check, Plus, Building2 } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useApiQuery, qk } from "@/lib/query";
import { SOLO_MODE, orgHomePath } from "@/lib/solo-mode";

/**
 * Org switcher anchored at the top of the sidebar (Vercel's team-switcher
 * pattern): the current org as an avatar + name, opening a dropdown of orgs to
 * switch between, plus shortcuts to the full list and creating one.
 */
export function SidebarOrgSwitcher({ onNavigate, rail = false }: { onNavigate?: () => void; /** Only the workspace's letter; nothing at all where there is only one. */ rail?: boolean } = {}) {
  const params = useParams<{ orgSlug?: string }>();
  const router = useRouter();
  const { client, token } = useSession();
  const orgSlug = params?.orgSlug ?? null;
  // Shared `orgs` query (PERF11): reuses the same cache entry as the page list
  // and `useOrgBySlug`, so the shell paints from cache and never fires a
  // duplicate org-list request on mount.
  const orgs =
    useApiQuery(
      qk.orgs(),
      () => wrap(async () => (await client.organizations.list()).organizations),
      { enabled: !!token },
    ).data;
  const go = (href: string) => {
    onNavigate?.();
    router.push(href);
  };

  const current = orgs?.find((o) => o.slug === orgSlug) ?? null;
  const label = current?.name ?? orgSlug ?? (SOLO_MODE ? "Account" : "Select organization");
  const seed = (label.trim()[0] ?? "S").toUpperCase();

  // Solo profile: somebody has one workspace of their own, and with it alone
  // there is nothing to switch. Whoever was let into another one (PXC-12) goes
  // between them here. Nobody makes a second.
  if (SOLO_MODE && (orgs?.length ?? 0) <= 1) {
    if (rail) return null;
    return (
      <div className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent text-sm font-semibold text-primary">
          {seed}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">{label}</span>
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Workspace: ${label}`} title={rail ? label : undefined} className={cn("flex items-center rounded-lg transition-colors hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring", rail ? "mx-auto gap-0.5 p-1.5" : "w-full gap-2 px-2 py-1.5 text-left")}>
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent text-sm font-semibold text-primary">
          {seed}
        </span>
        {!rail && <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">{label}</span>}
        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[240px]">
        <DropdownMenuLabel>{SOLO_MODE ? "Workspaces" : "Organizations"}</DropdownMenuLabel>
        {orgs?.map((o) => (
          <DropdownMenuItem key={o.id} onSelect={() => go(orgHomePath(o.slug))}>
            <Building2 className="h-4 w-4 opacity-70" />
            <span className="truncate">{o.name}</span>
            {SOLO_MODE && o.slug.startsWith("personal-") && <span className="text-xs text-muted-foreground">Your own</span>}
            {o.slug === orgSlug && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
        ))}
        {!SOLO_MODE && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => go("/orgs")}>
              View all organizations…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => go("/orgs")}>
              <Plus className="h-4 w-4 opacity-70" /> Create organization
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
