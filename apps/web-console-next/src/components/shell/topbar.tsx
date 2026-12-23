"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Search } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { appConfig } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import { SOLO_MODE, orgHomePath } from "@/lib/solo-mode";
import { AccountPicture } from "./account-picture";
import { inSettings } from "./nav-items";
import { ScopeSwitcher } from "./scope-switcher";
import { SidebarOrgSwitcher } from "./sidebar-org-switcher";
import { useNavSlug } from "./use-nav-slug";

/** Above the page on a phone: home, search, and the person, behind whom the settings are. The rest is in the tabs below. */
export function Topbar() {
  const slug = useNavSlug();
  const pathname = usePathname();
  const settings = inSettings(pathname, slug);
  const round = "grid h-11 w-11 shrink-0 place-items-center rounded-full transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden";
  return (
    <header className={cn("sticky top-0 z-30 border-b bg-background pt-safe", SOLO_MODE && "md:hidden")}>
      <div className="flex h-14 items-center gap-1 px-4 pr-2">
        {SOLO_MODE && (
          <Link href={slug ? orgHomePath(slug) : "/"} className="min-w-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Wordmark name={appConfig().productName} className="text-lg" />
          </Link>
        )}
        <ScopeSwitcher />
        <div className="ml-auto flex items-center">
          {SOLO_MODE && <SidebarOrgSwitcher rail />}
          {slug && (
            <Link href={`/orgs/${slug}/search`} aria-label="Search" aria-current={pathname === `/orgs/${slug}/search` ? "page" : undefined} className={round}>
              <Search className="h-5 w-5" aria-hidden />
            </Link>
          )}
          <Link href={slug ? `/orgs/${slug}/settings` : "/account"} aria-current={settings ? "page" : undefined} className={round}>
            <AccountPicture className="h-8 w-8 text-xs" />
            <span className="sr-only">Settings</span>
          </Link>
        </div>
      </div>
    </header>
  );
}
