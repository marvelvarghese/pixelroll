"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Building2, User2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { buildNavSections, isLinkActive } from "./nav-items";
import { NAV_ICONS } from "./sidebar";
import { useNavSlug } from "./use-nav-slug";

/**
 * The menu on a phone: the same places as beside the page on a wide window, in
 * reach of a thumb. There is no other one; the rest is behind the person in the
 * top bar.
 */
export function BottomTabs() {
  const pathname = usePathname();
  const orgSlug = useNavSlug();
  const tabs = orgSlug
    ? buildNavSections({ orgSlug })[0]!.links.map((l) => ({ ...l, icon: NAV_ICONS[l.icon]! }))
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
