"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { Boxes, FolderHeart, FolderKanban, Gauge, GitBranch, HardDrive, House, Images, Settings, Share2, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { Mark } from "@/components/brand";
import { useStand } from "@/components/photos/storage-stand";
import { appConfig } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import { SOLO_MODE, orgHomePath } from "@/lib/solo-mode";
import { useOrgBySlug } from "@/lib/use-org";
import { AccountPicture } from "./account-picture";
import { buildNavSections, inSettings, isLinkActive } from "./nav-items";
import { SidebarOrgSwitcher } from "./sidebar-org-switcher";
import { useNavSlug } from "./use-nav-slug";

export const NAV_ICONS: Record<string, LucideIcon> = { House, Images, FolderHeart, Share2, FolderKanban, Gauge, Settings, Boxes, GitBranch, SlidersHorizontal };

const PLACE = "flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-center text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const look = (active: boolean) => cn(PLACE, active ? "font-semibold text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground");

/**
 * The menu beside the page: the photos and who sees them. Below it, whether
 * they are safe; and the person, behind whom everything else is.
 */
export function Sidebar() {
  const params = useParams<{ projectSlug?: string }>();
  const pathname = usePathname();
  const orgSlug = useNavSlug();
  const links = buildNavSections({ orgSlug, projectSlug: params?.projectSlug ?? null }).flatMap((s) => s.links);
  // Storage has a line of its own here.
  const storage = SOLO_MODE && !!orgSlug && isLinkActive(`/orgs/${orgSlug}/storage`, pathname);
  const settings = !storage && inSettings(pathname, orgSlug);
  return (
    <aside className="sticky top-0 hidden h-dvh w-20 shrink-0 flex-col items-stretch self-start px-1.5 py-3 md:flex">
      <Link href={orgSlug ? orgHomePath(orgSlug) : "/"} aria-label={appConfig().productName} className="mx-auto mb-2 grid h-10 w-12 place-items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Mark className="h-7" />
      </Link>
      <SidebarOrgSwitcher rail />
      <nav aria-label="Main" className="scrollbar-none min-h-0 flex-1 overflow-y-auto py-1">
        <ul className="space-y-2">
          {links.map((link) => {
            const Icon = NAV_ICONS[link.icon] ?? Settings;
            const active = isLinkActive(link.href, pathname);
            return (
              <li key={link.href}>
                <Link href={link.href} aria-current={active ? "page" : undefined} className={look(active)}>
                  <Icon className="h-5 w-5" strokeWidth={active ? 2.5 : 2} aria-hidden />
                  <span className="max-w-full truncate">{link.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <nav aria-label="Storage and settings" className="shrink-0 space-y-2 pt-2">
        {SOLO_MODE && orgSlug && <StorageLine slug={orgSlug} active={storage} />}
        <Link href={orgSlug ? `/orgs/${orgSlug}/settings` : "/account"} aria-current={settings ? "page" : undefined} className={look(settings)}>
          <AccountPicture />
          Settings
        </Link>
      </nav>
    </aside>
  );
}

/** One quiet line: whether everything is safe. It leads to Storage, whatever it says, and has the whole width of the menu for it. */
function StorageLine({ slug, active }: { slug: string; active: boolean }) {
  const { org } = useOrgBySlug(slug);
  return org ? <Line orgId={org.id} slug={slug} active={active} /> : null;
}

function Line({ orgId, slug, active }: { orgId: string; slug: string; active: boolean }) {
  const stand = useStand(orgId);
  const tone = stand?.tone ?? "quiet";
  return (
    <Link href={`/orgs/${slug}/storage`} aria-current={active ? "page" : undefined} data-testid="storage-line" className={cn(look(active), "-mx-1.5 px-0", tone !== "quiet" && "font-semibold", tone === "bad" && "text-destructive-text", tone === "warn" && "text-warning-text")}>
      <HardDrive className="h-5 w-5" strokeWidth={active ? 2.5 : 2} aria-hidden />
      <span>
        {/* Named also where the line speaks of the photos only. */}
        {stand && !/storage/i.test(stand.text) && <span className="sr-only">Storage: </span>}
        {/* "2 copies" stays together. */}
        {(stand?.text ?? "Storage").replace(/(\d+) /, "$1\u00a0")}
      </span>
    </Link>
  );
}
