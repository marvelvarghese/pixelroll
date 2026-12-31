/**
 * Pure navigation model for the menu beside the page (`sidebar.tsx`) and the
 * tabs below it on a phone (`bottom-tabs.tsx`), which hold the same places.
 * Dependency-free (no React, no icons), so that what is where is unit-testable.
 * Icon resolution happens in the renderer.
 */

import { SOLO_MODE } from "../../lib/solo-mode";
import { buildSettingsNav, flattenSettingsNav } from "./settings-nav";

export interface NavLink {
  href: string;
  label: string;
  /** lucide icon name, resolved by the renderer. */
  icon: string;
}

export interface NavSection {
  /** stable id for keys/tests. */
  id: string;
  label: string;
  links: NavLink[];
}

export interface NavScope {
  orgSlug?: string | null;
  projectSlug?: string | null;
}

/**
 * Build the sidebar sections for the current URL scope. Org and project
 * sections only appear when their slug is present, matching the URL-driven
 * scope invariant (no local navigation state).
 *
 * Under the M0/Solo profile (`soloMode`) projects and usage/quota are
 * suppressed (hidden at the API edge too), and project scope never appears.
 * Defaults to the build flag; tests pass it explicitly for both profiles.
 */
export function buildNavSections(scope: NavScope, soloMode: boolean = SOLO_MODE): NavSection[] {
  const sections: NavSection[] = [];
  const orgSlug = scope.orgSlug ?? null;
  const projectSlug = scope.projectSlug ?? null;
  const orgBase = orgSlug ? `/orgs/${orgSlug}` : null;
  const projectBase = orgSlug && projectSlug ? `/orgs/${orgSlug}/projects/${projectSlug}` : null;

  // The Workspace/Organizations section is intentionally omitted: the org
  // switcher at the top of the sidebar is the home for org selection (and links
  // to the full list), so a separate "Organizations" nav row would be redundant.
  //
  // Account (Profile / Security activity) is likewise not a nav section — the
  // signed-in identity lives in the account chip at the bottom of the sidebar.

  if (orgBase) {
    // The photos, and who sees them. Nothing else is in the menu: what keeps the
    // photos, and what one sets once, is on the page of settings (PXD-13).
    sections.push({
      id: "photos",
      label: "Photos",
      links: [
        { href: `${orgBase}/home`, label: "Home", icon: "House" },
        { href: `${orgBase}/photos`, label: "Photos", icon: "Images" },
        { href: `${orgBase}/albums`, label: "Albums", icon: "FolderHeart" },
        { href: `${orgBase}/sharing`, label: "Sharing", icon: "Share2" },
      ],
    });

    // Solo: projects and usage are platform plumbing the B2C user never sees.
    if (!soloMode) {
      sections.push({
        id: "org",
        label: orgSlug ? `Org · ${orgSlug}` : "Organization",
        links: [
          { href: `${orgBase}/projects`, label: "Projects", icon: "FolderKanban" },
          { href: `${orgBase}/usage`, label: "Usage & quota", icon: "Gauge" },
        ],
      });
    }
  }

  // Project scope is suppressed entirely under Solo (no projects exist).
  if (projectBase && !soloMode) {
    sections.push({
      id: "project",
      label: projectSlug ? `Project · ${projectSlug}` : "Project",
      links: [
        { href: `${projectBase}/environments`, label: "Environments", icon: "Boxes" },
        { href: `${projectBase}/git`, label: "Git", icon: "GitBranch" },
        { href: `${projectBase}/config`, label: "Config", icon: "SlidersHorizontal" },
      ],
    });
  }

  return sections;
}

/**
 * Resolve the active link for a pathname: the longest matching `href` prefix
 * wins, so `/orgs/x/projects/y/environments` highlights Environments, not
 * Projects. `/orgs` (exact) only highlights when the path is exactly `/orgs`.
 */
export function isLinkActive(href: string, pathname: string | null): boolean {
  if (!pathname) return false;
  if (href === "/orgs") return pathname === "/orgs";
  if (href === "/account") return pathname === "/account";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * What is on the page of settings, in the words and the order the apps have
 * (specs/epics/pixelroll-mobile-app/look.md, 20.2). Backup and Free up space,
 * which come first there, are about the files on a phone: no browser has them.
 * What the apps leave out, for developers, comes last. Each keeps its own
 * address; only the way there is through this page.
 */
export function settingsGroups(orgSlug: string, soloMode: boolean = SOLO_MODE): NavSection[] {
  const at = `/orgs/${orgSlug}`;
  const rest = flattenSettingsNav(buildSettingsNav(orgSlug, soloMode)).map(({ href, label, icon }) => ({ href, label, icon }));
  const take = (path: string): NavLink[] => {
    const i = rest.findIndex((l) => l.href === `${at}/settings/${path}`);
    return i < 0 ? [] : rest.splice(i, 1);
  };
  const [notifications, plan, workspace, members, invitations] = [take("notifications"), take("billing"), take("general"), take("members"), take("invitations")];
  return [
    {
      id: "first",
      label: "Your photos",
      links: [
        { href: `${at}/storage`, label: "Storage", icon: "HardDrive" },
        { href: `${at}/people`, label: "People", icon: "Users" },
        { href: `${at}/import`, label: "Import", icon: "Import" },
      ],
    },
    {
      id: "looks",
      label: "Look and notifications",
      links: [{ href: `${at}/settings/photos`, label: "Photos", icon: "Images" }, ...notifications, { href: `${at}/settings/appearance`, label: "Appearance", icon: "SunMoon" }],
    },
    {
      id: "more",
      label: "More",
      links: [
        { href: `${at}/libraries`, label: "Libraries", icon: "Library" },
        { href: `${at}/storage/policies`, label: "Rules for copies", icon: "Split" },
        { href: `${at}/ai`, label: "AI", icon: "Sparkles" },
        { href: `${at}/apps`, label: "Apps", icon: "Blocks" },
        ...plan,
        ...workspace,
        ...members,
        ...invitations,
      ],
    },
    {
      id: "account",
      label: "Account",
      links: [
        { href: "/account", label: "Account", icon: "User2" },
        { href: "/account/security", label: "Security activity", icon: "ShieldCheck" },
        { href: `${at}/settings/about`, label: "About", icon: "Info" },
      ],
    },
    ...(rest.length ? [{ id: "developers", label: "For developers", links: rest }] : []),
  ];
}

/** Whether this page is one behind the settings: the account's own pages too, and Immich servers, which are among the apps. */
export function inSettings(pathname: string | null, orgSlug: string | null, soloMode: boolean = SOLO_MODE): boolean {
  if (!pathname) return false;
  if (pathname === "/account" || pathname.startsWith("/account/")) return true;
  if (!orgSlug) return false;
  return [`/orgs/${orgSlug}/settings`, `/orgs/${orgSlug}/immich`, ...settingsGroups(orgSlug, soloMode).flatMap((g) => g.links.map((l) => l.href))].some((h) => isLinkActive(h, pathname));
}
