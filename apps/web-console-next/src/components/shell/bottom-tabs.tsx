"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { Building2, FolderHeart, FolderKanban, Gauge, HardDrive, House, Images, Search, Settings, User2, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { navSlug } from "@/lib/last-org";
import { SOLO_MODE } from "@/lib/solo-mode";
import { isLinkActive } from "./nav-items";

interface Tab {
  href: string;
  label: string;
  icon: LucideIcon;
}

/**
 * Mobile bottom tab bar (`md:hidden`) for the primary product destinations —
 * the single biggest "native-app feel" upgrade. Thumb-reachable, fixed to the
 * bottom edge with home-indicator safe-area padding. The hamburger drawer still
 * owns the full/contextual nav (org switching, settings sub-pages, account).
 */
export function BottomTabs() {
  const params = useParams<{ orgSlug?: string }>();
  const pathname = usePathname();
  const orgSlug = navSlug(params?.orgSlug);

  // Solo suppresses projects and usage (metering) at the edge: no tabs for them.
  const tabs: Tab[] = orgSlug
    ? SOLO_MODE
      ? [
          { href: `/orgs/${orgSlug}/home`, label: "Home", icon: House },
          { href: `/orgs/${orgSlug}/photos`, label: "Photos", icon: Images },
          { href: `/orgs/${orgSlug}/albums`, label: "Albums", icon: FolderHeart },
          { href: `/orgs/${orgSlug}/search`, label: "Search", icon: Search },
          { href: `/orgs/${orgSlug}/storage`, label: "Storage", icon: HardDrive },
        ]
      : [
          { href: "/orgs", label: "Orgs", icon: Building2 },
          { href: `/orgs/${orgSlug}/projects`, label: "Projects", icon: FolderKanban },
          { href: `/orgs/${orgSlug}/usage`, label: "Usage", icon: Gauge },
          { href: `/orgs/${orgSlug}/settings`, label: "Settings", icon: Settings },
        ]
    : [
        { href: "/orgs", label: "Organizations", icon: Building2 },
        { href: "/account", label: "Account", icon: User2 },
      ];

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-background pb-safe md:hidden"
    >
      <div className="flex items-stretch">
        {tabs.map((tab) => {
          const active = isLinkActive(tab.href, pathname);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium transition-colors active:bg-accent/60",
                active ? "font-semibold text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className={cn("h-5 w-5", active && "stroke-[2.5]")} />
              <span className="truncate">{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
