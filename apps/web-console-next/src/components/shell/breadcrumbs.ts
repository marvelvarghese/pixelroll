import { SOLO_MODE, orgHomePath } from "../../lib/solo-mode";

/**
 * Pure breadcrumb model for org-scoped pages.
 *
 * Dependency-free (no React, no icons) so the path → trail derivation is
 * unit-testable, mirroring `settings-nav.ts`. The renderer lives in
 * `org-scope.tsx`. The URL is the source of truth for scope, so the trail is
 * derived from the pathname plus the already-resolved org — never from
 * client-side navigation state.
 */

export interface Crumb {
  label: string;
  /** Absent on the current (last) crumb — it is not a link. */
  href?: string;
}

/** Page labels for org-scoped leaf segments. */
const SEGMENT_LABELS: Record<string, string> = {
  projects: "Projects",
  environments: "Environments",
  usage: "Usage & quota",
  settings: "Settings",
  members: "Members",
  invitations: "Invitations",
  "api-keys": "API keys",
  webhooks: "Webhooks",
  billing: "Plan",
  "change-plan": "Change plan",
  config: "Config",
  audit: "Audit log",
  integrations: "Integrations",
  notifications: "Notifications",
  ai: "AI",
  home: "Home",
  photos: "Photos",
  favourites: "Favourites",
  archive: "Archive",
  locked: "Locked",
  cleanup: "Cleanup",
  trips: "Trips",
  trash: "Trash",
  memories: "On this day",
  search: "Search",
  albums: "Albums",
  sharing: "Sharing",
  people: "People",
  storage: "Storage",
  files: "Files",
  transfers: "Transfers",
  new: "Add storage",
  policies: "Rules for copies",
  libraries: "Libraries",
  import: "Import",
  apps: "Apps",
  general: "Workspace",
  appearance: "Appearance",
  about: "About",
  immich: "Immich servers",
  health: "Health",
  pools: "Pools",
  agents: "Agents",
};

const BEHIND_SETTINGS = new Set(["storage", "people", "import", "libraries", "ai", "apps", "immich"]);

/** What a page about one thing is called, where its id says nothing to a person; the page has its name. */
const ID_LABELS: Record<string, string> = { storage: "Connection", policies: "Policy", libraries: "Library", import: "One import", immich: "Server", albums: "Album", memories: "One day", trips: "One trip" };

/**
 * Segments that carry a dynamic child (a slug/id) we should render as its own
 * crumb. Maps the parent segment to the href suffix that makes the dynamic
 * crumb navigable (e.g. a project crumb links to its environments list).
 */
const DYNAMIC_CHILD_HREF: Record<string, string> = {
  projects: "/environments",
  storage: "",
  immich: "",
};

/**
 * Build the breadcrumb trail for an org-scoped pathname.
 *
 * The first crumb is always the org (display name, linking to the org's
 * Projects page — its de-facto home). Subsequent crumbs follow the pathname
 * segments after `/orgs/:orgSlug/`, using friendly labels for known segments
 * and the raw slug/id for dynamic ones. The final crumb is the current page
 * and carries no href.
 */
export function buildBreadcrumbs(args: {
  orgSlug: string;
  orgName: string;
  pathname: string | null;
  soloMode?: boolean;
}): Crumb[] {
  const { orgSlug, orgName, pathname, soloMode = SOLO_MODE } = args;
  const base = `/orgs/${orgSlug}`;
  const crumbs: Crumb[] = [{ label: orgName, href: orgHomePath(orgSlug, soloMode) }];

  if (!pathname || !pathname.startsWith(`${base}`)) {
    // Foreign path (shouldn't happen inside OrgScope) — org crumb only.
    return [{ label: orgName }];
  }

  const rest = pathname.slice(base.length).split("/").filter(Boolean);
  // What is reached through the settings says so; Immich servers are among the apps.
  if (soloMode && BEHIND_SETTINGS.has(rest[0] ?? "")) crumbs.push({ label: "Settings", href: `${base}/settings` });
  if (soloMode && rest[0] === "immich") crumbs.push({ label: "Apps", href: `${base}/apps` });
  let href = base;
  for (let i = 0; i < rest.length; i++) {
    const segment = rest[i]!;
    const prev = i > 0 ? rest[i - 1]! : null;
    href += `/${segment}`;
    const isLast = i === rest.length - 1;

    let label = segment === "new" && prev !== "storage" ? "New" : SEGMENT_LABELS[segment];
    let crumbHref: string | undefined = href;
    if (label === undefined) {
      // Dynamic segment (slug/id): label is the raw value; link it onward to
      // its canonical child page when we know one (project → environments).
      // A storage connection's id says nothing to a person; its page has its name.
      label = ID_LABELS[prev ?? ""] ?? segment;
      const childSuffix = prev ? DYNAMIC_CHILD_HREF[prev] : undefined;
      crumbHref = childSuffix !== undefined ? `${href}${childSuffix}` : undefined;
    }

    // The days have no list of their own.
    if (segment === "memories") crumbHref = undefined;

    if (isLast || crumbHref === undefined) crumbs.push({ label });
    else crumbs.push({ label, href: crumbHref });
  }

  // `/orgs/:slug` itself: the org crumb is the page.
  if (rest.length === 0) return [{ label: orgName }];

  return crumbs;
}
