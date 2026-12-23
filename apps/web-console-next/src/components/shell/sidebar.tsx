"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  Boxes,
  KeyRound,
  Settings,
  SlidersHorizontal,
  ScrollText,
  Receipt,
  Users,
  Mail,
  Webhook,
  ShieldCheck,
  Bell,
  Gauge,
  User2,
  Plug,
  GitBranch,
  House,
  Images,
  Search,
  FolderHeart,
  Share2,
  HardDrive,
  Import,
  Sparkles,
  Smartphone,
  Blocks,
  Library,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { appConfig } from "@/lib/app-config";
import { navSlug } from "@/lib/last-org";
import { useSession } from "@/lib/session";
import { SOLO_MODE, orgHomePath } from "@/lib/solo-mode";
import { Mark } from "@/components/brand";
import { buildNavSections, isLinkActive } from "./nav-items";
import { buildSettingsNav, flattenSettingsNav, isSettingsLinkActive } from "./settings-nav";
import { SidebarAccount } from "./sidebar-account";
import { SidebarOrgSwitcher } from "./sidebar-org-switcher";
import { SidebarFind } from "./sidebar-find";

const ICONS: Record<string, LucideIcon> = {
  House,
  Building2,
  FolderKanban,
  Boxes,
  KeyRound,
  Settings,
  SlidersHorizontal,
  ScrollText,
  Receipt,
  Users,
  Mail,
  Webhook,
  ShieldCheck,
  Bell,
  Gauge,
  User2,
  Plug,
  GitBranch,
  Images,
  Search,
  FolderHeart,
  Share2,
  HardDrive,
  Import,
  Sparkles,
  Smartphone,
  Blocks,
  Library,
};

/**
 * What the drawer on a phone holds. Within `/settings` it has the pages of
 * Settings and a way back. `onNavigate` lets the drawer close itself.
 */
export function NavContent({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const params = useParams<{ orgSlug?: string; projectSlug?: string }>();
  const pathname = usePathname();
  const orgSlug = navSlug(params?.orgSlug);

  const inSettings = !!orgSlug && !!pathname && pathname.startsWith(`/orgs/${orgSlug}/settings`);

  return (
    <div key={inSettings ? "settings" : "product"}>
      {inSettings ? (
        <SettingsNavContent
          orgSlug={orgSlug}
          pathname={pathname}
          onNavigate={onNavigate}
        />
      ) : (
        <ProductNav
          orgSlug={orgSlug}
          projectSlug={params?.projectSlug ?? null}
          pathname={pathname}
          onNavigate={onNavigate}
        />
      )}
    </div>
  );
}

function ProductNav({
  orgSlug,
  projectSlug,
  pathname,
  onNavigate,
}: {
  orgSlug: string | null;
  projectSlug: string | null;
  pathname: string | null;
  onNavigate?: (() => void) | undefined;
}) {
  const sections = buildNavSections({ orgSlug, projectSlug });
  return (
    <nav aria-label="Main" className="space-y-5 px-2 pb-4 pt-3">
      {sections.map((section) => (
        <Section key={section.id} label={section.label}>
          {section.links.map((link) => {
            const Icon = ICONS[link.icon] ?? Settings;
            return (
              <SidebarLink
                key={link.href}
                href={link.href}
                icon={Icon}
                active={[link.href, ...(link.also ?? [])].some((h) => isLinkActive(h, pathname))}
                onClick={onNavigate}
                chevron={!!link.subPanel}
              >
                {link.label}
              </SidebarLink>
            );
          })}
        </Section>
      ))}
    </nav>
  );
}

function SettingsNavContent({ orgSlug, pathname, onNavigate }: { orgSlug: string; pathname: string; onNavigate?: (() => void) | undefined }) {
  return (
    <nav aria-label="Settings" className="px-2 pb-4 pt-3">
      <Link href={orgHomePath(orgSlug)} {...(onNavigate ? { onClick: onNavigate } : {})} aria-label="Back to app" className="mb-2 flex h-11 items-center gap-2 rounded-lg px-2 font-semibold hover:bg-accent">
        <ChevronLeft className="h-5 w-5 text-muted-foreground" aria-hidden />
        Settings
      </Link>
      <SettingsLinks orgSlug={orgSlug} pathname={pathname} onNavigate={onNavigate} />
    </nav>
  );
}

function SettingsLinks({ orgSlug, pathname, onNavigate }: { orgSlug: string; pathname: string | null; onNavigate?: (() => void) | undefined }) {
  return (
    <ul className="space-y-0.5">
      {flattenSettingsNav(buildSettingsNav(orgSlug)).map((link) => {
        const active = isSettingsLinkActive(link, pathname);
        return (
          <li key={link.href}>
            <Link
              href={link.href}
              {...(onNavigate ? { onClick: onNavigate } : {})}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center rounded-lg px-3 text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:min-h-9 md:text-sm",
                active ? "bg-accent font-semibold text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {link.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The rail: every place in the console, a picture and a word each, so that what
 * is beside it has the width. It stays while the page scrolls, and scrolls by
 * itself in a low window.
 */
export function Sidebar() {
  const params = useParams<{ orgSlug?: string; projectSlug?: string }>();
  const pathname = usePathname();
  const { target } = useSession();
  const orgSlug = navSlug(params?.orgSlug);
  const sections = buildNavSections({ orgSlug, projectSlug: params?.projectSlug ?? null });
  return (
    <aside className="sticky top-0 hidden h-dvh w-24 shrink-0 flex-col items-stretch self-start px-1.5 py-3 md:flex">
      <Link href={orgSlug ? orgHomePath(orgSlug) : "/"} aria-label={appConfig().productName} className="mx-auto mb-1 grid h-10 w-12 place-items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Mark className="h-7" />
      </Link>
      <SidebarOrgSwitcher rail />
      <nav aria-label="Main" className="scrollbar-none min-h-0 flex-1 space-y-2.5 overflow-y-auto py-1">
        {sections.map((section) => (
          <ul key={section.id} aria-label={section.label} className="space-y-0.5">
            {section.links.map((link) => {
              const Icon = ICONS[link.icon] ?? Settings;
              const active = [link.href, ...(link.also ?? [])].some((h) => isLinkActive(h, pathname));
              return (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex flex-col items-center gap-px rounded-lg px-1 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      active ? "font-semibold text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <Icon className="h-5 w-5" strokeWidth={active ? 2.5 : 2} aria-hidden />
                    <span className="max-w-full truncate">{link.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        ))}
      </nav>
      <div className="shrink-0 space-y-0.5 pt-2">
        <SidebarFind rail />
        {/* Which copy of the product this is, where that is not the real one. */}
        {SOLO_MODE && target.name !== "prod" && <p className="truncate text-center text-xs text-muted-foreground">{target.name}</p>}
        <SidebarAccount rail />
      </div>
    </aside>
  );
}

/** The pages of Settings, beside them on a wide window; in the drawer on a phone. */
export function SettingsRail() {
  const pathname = usePathname();
  const orgSlug = useParams<{ orgSlug?: string }>()?.orgSlug ?? "";
  return (
    <nav aria-label="Settings" className="sticky top-6 hidden w-44 shrink-0 self-start md:block">
      <SettingsLinks orgSlug={orgSlug} pathname={pathname} />
    </nav>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="px-3 py-1 text-sm font-semibold">{label}</p>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function SidebarLink({
  href,
  icon: Icon,
  active,
  onClick,
  chevron = false,
  children,
}: {
  href: string;
  icon: LucideIcon;
  active: boolean;
  onClick?: (() => void) | undefined;
  /** Show a trailing › to signal the link opens a nested sidebar panel. */
  chevron?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      {...(onClick ? { onClick } : {})}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-lg px-3 text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active ? "bg-accent font-semibold text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      <Icon className="h-5 w-5" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {chevron && <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />}
    </Link>
  );
}
