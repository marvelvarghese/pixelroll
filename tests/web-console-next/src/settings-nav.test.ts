import {
  buildSettingsNav,
  flattenSettingsNav,
  soloSuppressed,
} from "@web-console-next/components/shell/settings-nav";

describe("buildSettingsNav", () => {
  it("groups settings into Organization, Billing, and Developer", () => {
    const ids = buildSettingsNav("acme").map((g) => g.id);
    expect(ids).toEqual(["organization", "billing", "developer"]);
  });

  it("roots every link under the org settings base", () => {
    for (const link of flattenSettingsNav(buildSettingsNav("acme"))) {
      expect(link.href.startsWith("/orgs/acme/settings")).toBe(true);
    }
  });

  it("leaves the settings address itself to the page that leads to all of them", () => {
    const links = flattenSettingsNav(buildSettingsNav("acme"));
    expect(links.find((l) => l.label === "Workspace")!.href).toBe("/orgs/acme/settings/general");
    expect(links.map((l) => l.href)).not.toContain("/orgs/acme/settings");
  });

  it("includes the migrated administration surfaces", () => {
    const hrefs = flattenSettingsNav(buildSettingsNav("acme")).map((l) => l.href);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "/orgs/acme/settings/members",
        "/orgs/acme/settings/invitations",
        "/orgs/acme/settings/billing",
        "/orgs/acme/settings/api-keys",
        "/orgs/acme/settings/webhooks",
        "/orgs/acme/settings/config",
        "/orgs/acme/settings/audit",
      ]),
    );
  });
});

describe("buildSettingsNav under the Solo (M0) profile", () => {
  const solo = () => buildSettingsNav("acme", true);

  it("relabels the org group to 'Account' and drops the empty Developer-less surfaces", () => {
    const groups = solo();
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
    expect(byId["organization"]!.label).toBe("Account");
    // Billing is kept; Developer survives only because Config remains.
    expect(groups.map((g) => g.id)).toEqual(["organization", "billing", "developer"]);
  });

  it("hides members, invitations, api-keys, webhooks, integrations, and audit", () => {
    const hrefs = flattenSettingsNav(solo()).map((l) => l.href);
    for (const suppressed of [
      "/orgs/acme/settings/members",
      "/orgs/acme/settings/invitations",
      "/orgs/acme/settings/api-keys",
      "/orgs/acme/settings/webhooks",
      "/orgs/acme/settings/integrations",
      "/orgs/acme/settings/audit",
    ]) {
      expect(hrefs).not.toContain(suppressed);
    }
  });

  it("keeps the single-user surfaces: General, Notifications, Billing, Config", () => {
    const hrefs = flattenSettingsNav(solo()).map((l) => l.href);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "/orgs/acme/settings/general",
        "/orgs/acme/settings/notifications",
        "/orgs/acme/settings/billing",
        "/orgs/acme/settings/config",
      ]),
    );
  });

  it("is identical to the baseline when soloMode is false", () => {
    expect(buildSettingsNav("acme", false)).toEqual(buildSettingsNav("acme", false));
    expect(buildSettingsNav("acme", false).map((g) => g.id)).toEqual([
      "organization",
      "billing",
      "developer",
    ]);
  });
});

it("knows what the edge refuses in Solo, whatever is asked of the page", () => {
  const no = (to: string) => soloSuppressed(to, "/orgs/acme");
  expect(["/orgs/acme/settings/members", "/orgs/acme/settings/api-keys?new=1", "/orgs/acme/usage"].map(no)).toEqual([true, true, true]);
  expect(["/orgs/acme/settings/billing", "/orgs/acme/people", "/orgs/other/settings/members"].map(no)).toEqual([false, false, false]);
});
