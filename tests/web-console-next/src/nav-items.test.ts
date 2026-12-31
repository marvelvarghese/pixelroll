import { buildNavSections, inSettings, isLinkActive, settingsGroups } from "@web-console-next/components/shell/nav-items";

describe("buildNavSections", () => {
  it("does not render Workspace/Account nav sections (org switcher + account chip own those)", () => {
    const ids = buildNavSections({ orgSlug: "acme" }).map((s) => s.id);
    expect(ids).not.toContain("workspace");
    expect(ids).not.toContain("account");
    const allHrefs = buildNavSections({ orgSlug: "acme" }).flatMap((s) => s.links.map((l) => l.href));
    expect(allHrefs).not.toContain("/orgs"); // Organizations link removed
    expect(allHrefs).not.toContain("/account");
    expect(allHrefs).not.toContain("/account/security");
  });

  it.each([true, false])("leaves settings to the person below the menu (solo: %s)", (solo: boolean) => {
    expect(buildNavSections({ orgSlug: "acme" }, solo).flatMap((s) => s.links.map((l) => l.href))).not.toContain("/orgs/acme/settings");
  });

  it("returns no sections when there is no org scope", () => {
    expect(buildNavSections({})).toHaveLength(0);
  });

  it("omits org/project sections without slugs", () => {
    const ids = buildNavSections({}).map((s) => s.id);
    expect(ids).not.toContain("org");
    expect(ids).not.toContain("project");
  });

  it("adds a product-focused org section when orgSlug is present", () => {
    const org = buildNavSections({ orgSlug: "acme" }).find((s) => s.id === "org")!;
    const hrefs = org.links.map((l) => l.href);
    expect(hrefs).toContain("/orgs/acme/projects");
    expect(hrefs).toContain("/orgs/acme/usage");
    expect(org.label).toBe("Org · acme");
  });

  it("keeps org administration out of the primary sidebar (moved under Settings)", () => {
    const org = buildNavSections({ orgSlug: "acme" }).find((s) => s.id === "org")!;
    const hrefs = org.links.map((l) => l.href);
    // These now live behind the dedicated Settings surface.
    expect(hrefs).not.toContain("/orgs/acme/members");
    expect(hrefs).not.toContain("/orgs/acme/billing");
    expect(hrefs).not.toContain("/orgs/acme/webhooks");
  });

  it("keeps the Settings link active across nested settings pages", () => {
    expect(isLinkActive("/orgs/acme/settings", "/orgs/acme/settings")).toBe(true);
    expect(isLinkActive("/orgs/acme/settings", "/orgs/acme/settings/webhooks")).toBe(true);
    expect(isLinkActive("/orgs/acme/settings", "/orgs/acme/settings/members")).toBe(true);
  });

  it("adds the project section only when both slugs are present", () => {
    expect(buildNavSections({ orgSlug: "acme" }).find((s) => s.id === "project")).toBeUndefined();
    const project = buildNavSections({ orgSlug: "acme", projectSlug: "web" }).find((s) => s.id === "project")!;
    expect(project.links[0]!.href).toBe("/orgs/acme/projects/web/environments");
  });
});

describe("buildNavSections under the Solo (M0) profile", () => {
  it("holds four places and nothing else: no Projects, no Usage", () => {
    const sections = buildNavSections({ orgSlug: "acme" }, true);
    expect(sections.flatMap((s) => s.links.map((l) => [l.label, l.href]))).toEqual([
      ["Home", "/orgs/acme/home"],
      ["Photos", "/orgs/acme/photos"],
      ["Albums", "/orgs/acme/albums"],
      ["Sharing", "/orgs/acme/sharing"],
    ]);
  });

  // specs/epics/pixelroll-mobile-app/look.md, 20.2: the same words and order as
  // in the apps. Backup and Free up space are only there; Security activity
  // stands beside Account, and Config, which the apps leave out, is last.
  it("has the settings in the words and the order of the apps, at the addresses they had", () => {
    expect(settingsGroups("acme", true).map((g) => [g.label, ...g.links.map((l) => `${l.label} ${l.href}`)])).toEqual([
      ["Your photos", "Storage /orgs/acme/storage", "People /orgs/acme/people", "Import /orgs/acme/import"],
      ["Look and notifications", "Photos /orgs/acme/settings/photos", "Notifications /orgs/acme/settings/notifications", "Appearance /orgs/acme/settings/appearance"],
      ["More", "Libraries /orgs/acme/libraries", "Rules for copies /orgs/acme/storage/policies", "AI /orgs/acme/ai", "Apps /orgs/acme/apps", "Plan /orgs/acme/settings/billing", "Workspace /orgs/acme/settings/general"],
      ["Account", "Account /account", "Security activity /account/security", "About /orgs/acme/settings/about"],
      ["For developers", "Config /orgs/acme/settings/config"],
    ]);
  });

  it("loses none of the settings outside Solo either", () => {
    const all = settingsGroups("acme", false).flatMap((g) => g.links.map((l) => l.href));
    for (const p of ["general", "members", "invitations", "notifications", "billing", "api-keys", "webhooks", "integrations", "config", "audit"]) expect(all).toContain(`/orgs/acme/settings/${p}`);
    expect(new Set(all).size).toBe(all.length);
  });

  it("suppresses the project section even when a project slug is present", () => {
    const sections = buildNavSections({ orgSlug: "acme", projectSlug: "web" }, true);
    expect(sections.find((s) => s.id === "project")).toBeUndefined();
  });

  it("keeps the full baseline section when soloMode is false", () => {
    const org = buildNavSections({ orgSlug: "acme" }, false).find((s) => s.id === "org")!;
    expect(org.label).toBe("Org · acme");
    expect(org.links.map((l) => l.href)).toEqual([
      "/orgs/acme/projects",
      "/orgs/acme/usage",
    ]);
  });
});

describe("isLinkActive", () => {
  it("matches /orgs only exactly (not nested org pages)", () => {
    expect(isLinkActive("/orgs", "/orgs")).toBe(true);
    expect(isLinkActive("/orgs", "/orgs/acme/projects")).toBe(false);
  });

  it("matches /account exactly so it does not swallow /account/security", () => {
    expect(isLinkActive("/account", "/account")).toBe(true);
    expect(isLinkActive("/account", "/account/security")).toBe(false);
    expect(isLinkActive("/account/security", "/account/security")).toBe(true);
  });

  it("matches a link when the path is the href or a child of it", () => {
    expect(isLinkActive("/orgs/acme/usage", "/orgs/acme/usage")).toBe(true);
    expect(isLinkActive("/orgs/acme/webhooks", "/orgs/acme/webhooks/ep_123")).toBe(true);
  });

  it("does not match sibling prefixes", () => {
    expect(isLinkActive("/orgs/acme/api-keys", "/orgs/acme/api-keys-archive")).toBe(false);
  });

  it("returns false for a null pathname", () => {
    expect(isLinkActive("/orgs", null)).toBe(false);
  });
});

describe("inSettings", () => {
  it("is true for every page behind the settings, and what is below it", () => {
    for (const p of ["settings", "settings/billing/change-plan", "settings/general", "storage", "storage/con_1/files", "people", "import/imp_1", "libraries/new", "ai", "apps", "immich/ims_1"]) expect([p, inSettings(`/orgs/acme/${p}`, "acme", true)]).toEqual([p, true]);
    expect([inSettings("/account", null), inSettings("/account/security", "acme")]).toEqual([true, true]);
  });

  it("is false for the menu's own places, search, sibling prefixes and no address", () => {
    for (const p of ["home", "photos", "albums/alb_1", "sharing", "search", "settings-archive", "storages"]) expect([p, inSettings(`/orgs/acme/${p}`, "acme", true)]).toEqual([p, false]);
    expect([inSettings(null, "acme"), inSettings("/orgs/other/storage", "acme"), inSettings("/accounts", "acme"), inSettings("/orgs/acme/storage", null)]).toEqual([false, false, false, false]);
  });

  it("knows the baseline's administration pages too", () => {
    expect(inSettings("/orgs/acme/settings/webhooks/ep_123", "acme", false)).toBe(true);
  });
});
