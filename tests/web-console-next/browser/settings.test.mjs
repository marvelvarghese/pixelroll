// The settings of a workspace, its plan, and the person's own account (PXD-8).
// The local stack has no billing, notifications, config or audit, so those
// answers are given here, in the shapes of packages/contracts and with the
// plans of apps/billing-worker/src/plan-catalog.ts.
//   PHOTOS=3     SHOTS=<folder> for pictures
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, CONSOLE, DESKTOP, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const DAY = "2026-12-01T09:00:00.000Z";
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const plan = (code, name, cents, billingInterval = "month") => ({ id: `plan_${code}`, code, name, description: `raw description of ${code}`, status: "active", billingInterval, priceAmountCents: cents, priceCurrency: "usd", metadata: null, createdAt: DAY, updatedAt: DAY });
const PLANS = [plan("free", "Free", 0), plan("pro", "Pro", 2000), plan("business", "Business", 9900), plan("enterprise", "Enterprise", 0, "none")];
const right = (entitlementKey, limitValue, enabled = true) => ({ id: entitlementKey, orgId: "o", subscriptionId: null, entitlementKey, valueType: limitValue === null ? "boolean" : "quantity", enabled, limitValue, source: "plan", metadata: null, createdAt: DAY, updatedAt: DAY });
const RIGHTS = [right("limit.projects", 3), right("limit.members", 6), right("feature.multi_org", null, false), right("feature.custom_domains", null, false)];
const invoice = (n, status) => ({ id: `inv_${n}`, orgId: "o", billingCustomerId: "c", subscriptionId: "s", number: `PR-000${n}`, status, amountDueCents: 2000, amountPaidCents: status === "paid" ? 2000 : 0, currency: "usd", issuedAt: DAY, dueAt: DAY, paidAt: null, periodStart: DAY, periodEnd: DAY, provider: "x", providerInvoiceId: null, hostedUrl: "https://example.com/receipt", metadata: null, createdAt: DAY, updatedAt: DAY });
const sub = { id: "s", orgId: "o", billingCustomerId: "c", planId: "plan_pro", status: "active", currentPeriodStart: DAY, currentPeriodEnd: "2027-01-01T09:00:00.000Z", trialEnd: null, cancelAt: null, canceledAt: null, provider: "x", providerSubscriptionId: "ps", metadata: null, createdAt: DAY, updatedAt: DAY };
const summary = (code) => ({ customer: null, activeSubscription: code === "free" ? null : sub, plan: PLANS.find((p) => p.code === code), entitlements: RIGHTS });
const setting = { id: "set_1", orgId: "o", projectId: null, environmentId: null, scopeKind: "organization", key: "timeline.columns", value: 5, description: "How many", createdAt: DAY, updatedAt: DAY };
const event = (n, eventType, outcome) => ({ id: `se_${n}`, eventType, outcome, occurredAt: DAY, requestId: null, correlationId: null, ip: "203.0.113.7", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", metadata: {} });
const phone = (id, name) => ({ id, name, kind: "android", current: false, createdAt: DAY, lastUsedAt: DAY });

const ANSWERS = {
  "billing/summary": summary("free"),
  "billing/entitlements": { entitlements: RIGHTS },
  "billing/invoices": { invoices: [], nextCursor: null },
  "billing/plans": { plans: PLANS },
  "billing/payment-methods": { paymentMethods: [] },
  "config/settings": { settings: [setting] },
  "config/feature-flags": { featureFlags: [] },
  "config/secrets": { secrets: [] },
  "notifications/preferences": { preferences: [] },
  "auth/profile": { user: { id: "usr_owner", email: "asha@example.com", displayName: "Asha Menon" } },
  "auth/devices": [phone("dev_1", "Asha's Pixel"), phone("dev_2", "Old phone")],
  "auth/account/deletion": { email: "asha@example.com", undoDays: 0, storage: [{ name: "Family R2", files: 12480, bytes: 9e10 }], encryptedLibraries: 1, workspaces: [{ id: "org_1", slug: "home", name: "Menon family", people: 0, what: "ends" }, { id: "org_2", slug: "club", name: "Hiking club", people: 4, what: "goes_on" }] },
  "auth/account/deletion:code": { challengeId: "chl_1", expiresAt: DAY, emailHint: "a***@example.com" },
  "auth/security-events": { securityEvents: [event(1, "session.created", "success"), event(2, "login.complete.failed", "failure")] },
  "/projects": { projects: [] },
  "/api-keys": { apiKeys: [] },
  "/webhooks/endpoints": { endpoints: [] },
  "/integrations": { connections: [] },
  "/audit": { auditEntries: [] },
};
const PAGES = {
  settings: `${AT}/settings`,
  general: `${AT}/settings/general`,
  notifications: `${AT}/settings/notifications`,
  billing: `${AT}/settings/billing`,
  plans: `${AT}/settings/billing/change-plan`,
  config: `${AT}/settings/config`,
  photos: `${AT}/settings/photos`,
  appearance: `${AT}/settings/appearance`,
  about: `${AT}/settings/about`,
  account: `${CONSOLE}/account`,
  security: `${CONSOLE}/account/security`,
  delete: `${CONSOLE}/account/delete`,
  "delete-public": `${CONSOLE}/delete-account`,
  "delete-done": `${CONSOLE}/delete-account?done=1`,
  members: `${AT}/settings/members`,
  invitations: `${AT}/settings/invitations`,
  keys: `${AT}/settings/api-keys`,
  audit: `${AT}/settings/audit`,
  webhooks: `${AT}/settings/webhooks`,
  integrations: `${AT}/settings/integrations`,
  usage: `${AT}/usage`,
  projects: `${AT}/projects`,
};

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

/** A page whose API gives these answers; a number is a failure with that status. */
const visit = async (path, how = {}, over = {}) => {
  const page = await open(browser, how);
  const all = { ...ANSWERS, ...over };
  await page.route(/\/v1\//, async (r) => {
    const { pathname } = new URL(r.request().url());
    const key = Object.keys(all).find((k) => pathname.endsWith(k));
    if (!key) return r.continue();
    if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    const a = all[key];
    if (typeof a === "number") return r.fulfill({ status: a, headers: cors, json: { error: { code: { 401: "unauthenticated", 403: "forbidden", 404: "not_found" }[a] ?? "bad_request", message: "raw words of the API /v1/organizations/org_0123456789abcdef0123456789abcdef/something", details: {}, requestId: "r" } } });
    return r.fulfill({ headers: cors, json: { data: a, meta: { requestId: "r", cursor: null } } });
  });
  await page.goto(path);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await settle(page);
  return page;
};
const check = async (page, name) => {
  await settle(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, `${name} is wider than the screen`);
  assert.equal(await page.getByText("raw words of the API").count(), 0, name);
  assert.equal(await page.locator("h1").count(), 1, name);
  assert.deepEqual([...(await faults(page)), ...page.problems.splice(0)], [], name);
};
const LOOKS = [["wide", { viewport: DESKTOP }], ["phone", { viewport: PHONE, theme: "dark" }], ["small", { viewport: { width: 320, height: 640 } }]];

for (const [name, path] of Object.entries(PAGES))
  test(`${name}: wide, on a phone and at 320 px`, async () => {
    await Promise.all(
      LOOKS.map(async ([look, how]) => {
        const page = await visit(path, how);
        await check(page, `${name}-${look}`);
        await page.context().close();
      }),
    );
  });

test("what cannot be read says so in words, and the rest of the page stays", async () => {
  const down = Object.fromEntries(Object.keys(ANSWERS).map((k) => [k, 400]));
  for (const name of ["notifications", "billing", "plans", "config", "account", "security", "keys", "audit", "webhooks", "integrations"]) {
    const page = await visit(PAGES[name], { viewport: PHONE }, down);
    await page.getByText(/^Could not load/).first().waitFor().catch(() => assert.fail(`${name} does not say what failed`));
    await check(page, `${name}-failed`);
    await page.context().close();
  }
});

test("a plan that could not be read is not taken for the Free one", async () => {
  const page = await visit(PAGES.plans, {}, { "billing/summary": 400 });
  await page.getByText("Could not load the plans").waitFor();
  assert.equal(await page.getByText("Current", { exact: true }).count(), 0);
});

test("a paid plan, its invoices, and choosing another by keyboard", async () => {
  const paid = { "billing/summary": summary("pro"), "billing/invoices": { invoices: [invoice(2, "open"), invoice(1, "paid")], nextCursor: null }, "billing/payment-methods": { paymentMethods: [{ id: "pm", brand: "visa", last4: "4242", expMonth: 4, expYear: 2029, isDefault: true }] } };
  for (const [look, how] of LOOKS) {
    const page = await visit(PAGES.billing, how, paid);
    await page.getByRole("cell", { name: /^PR-0001/ }).waitFor();
    await check(page, `billing-paid-${look}`);
    await page.context().close();
  }
  const page = await visit(PAGES.plans, {}, paid);
  // Nothing the product does not have, and none of the catalog's own words.
  assert.doesNotMatch(await page.locator("main").innerText(), /project|organi[sz]ation|raw description|Popular|SSO/i);
  const business = page.getByRole("button", { name: /^Business/ });
  await business.focus();
  await page.keyboard.press("Enter");
  assert.equal(await business.getAttribute("aria-pressed"), "true");
  await check(page, "plans-chosen");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("dialog", { name: "Switch to Business" }).waitFor();
  await check(page, "plans-confirm");
});

test("signing out from the account page ends the session on the server as well", async () => {
  const page = await visit(PAGES.account);
  const ended = page.waitForRequest((r) => r.url().endsWith("/v1/auth/logout") && r.method() === "POST");
  await page.locator("main").getByRole("button", { name: "Sign out" }).click();
  await ended;
  await page.waitForURL(/\/login/);
});

test("a link straight to one's account has the menu, in a browser that has not seen a workspace", async () => {
  for (const viewport of [DESKTOP, PHONE]) {
    const page = await visit(PAGES.account, { viewport });
    await page.getByRole("navigation").getByRole("link", { name: "Photos" }).first().waitFor();
    assert.equal(await page.getByText("Organizations").count(), 0);
    await page.context().close();
  }
});

test("what happened on the account is in words", async () => {
  const page = await visit(PAGES.security, { viewport: PHONE });
  await page.getByText("Signed in", { exact: true }).waitFor();
  assert.equal(await page.getByText("Safari on iPhone, from 203.0.113.7").count(), 2);
  assert.doesNotMatch(await page.locator("main").innerText(), /session\.created|Mozilla/);
});

test("a lost phone is signed out, and nobody is asked about phones who has none", async () => {
  const page = await visit(PAGES.security, { viewport: PHONE });
  await page.getByRole("button", { name: "Sign out Old phone" }).click();
  const dialog = page.getByRole("dialog", { name: "Sign out Old phone?" });
  await dialog.waitFor();
  await check(page, "phones-confirm");
  const ended = page.waitForRequest((r) => r.method() === "DELETE");
  await dialog.getByRole("button", { name: "Sign out" }).click();
  assert.match((await ended).url(), /\/v1\/auth\/devices\/dev_2$/);
  await page.context().close();

  const none = await visit(PAGES.security, {}, { "auth/devices": [] });
  await none.getByText("Signed in", { exact: true }).waitFor();
  assert.equal(await none.getByRole("heading", { name: "Phones" }).count(), 0);
});

test("an account is deleted only with the files spoken for, the code, and the address typed; then nobody is signed in", async () => {
  const page = await visit(PAGES.account, { viewport: PHONE }, { "auth/session": 401 });
  await page.getByRole("link", { name: "Delete account" }).click();
  await page.getByRole("heading", { level: 1, name: "Delete your account" }).waitFor();
  const asked = [];
  page.on("request", (r) => r.method() === "POST" && /deletion/.test(r.url()) && asked.push([new URL(r.url()).pathname.split("/").at(-1), r.postDataJSON?.() ?? null]));
  const go = page.getByRole("button", { name: "Email me a code" });
  await go.click();
  await page.getByText("Choose one").waitFor();
  assert.deepEqual(asked, []);
  await page.getByRole("radio", { name: /Leave them there/ }).check();
  await go.click();
  const dialog = page.getByRole("dialog", { name: "Delete your account?" });
  await dialog.waitFor();
  await check(page, "delete-dialog");
  const remove = dialog.getByRole("button", { name: "Delete my account" });
  await remove.click();
  await dialog.getByText("Type asha@example.com").waitFor();
  await dialog.getByLabel(/Code sent to/).fill("123456");
  await dialog.getByLabel("Your email address").fill("asha@example.com");
  assert.equal(asked.length, 1);
  await remove.click();
  await page.getByRole("heading", { level: 1, name: "Your account is closed" }).waitFor();
  assert.deepEqual(asked[1], ["deletion", { confirm: "asha@example.com", challengeId: "chl_1", code: "123456", files: "keep" }]);
  await page.waitForFunction(() => !Object.keys(localStorage).some((k) => k.endsWith(".token")));
  await page.context().close();
});

test("a workspace that others are in is handed over first; where accounts cannot be deleted, nothing speaks of it", async () => {
  const shared = { email: "asha@example.com", undoDays: 0, storage: [], encryptedLibraries: 0, workspaces: [{ id: "org_1", slug: "home", name: "Menon family", people: 2, what: "hand_over" }] };
  const page = await visit(PAGES.delete, { viewport: PHONE }, { "auth/account/deletion": shared });
  await page.getByRole("heading", { name: "Give these another owner first" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Email me a code" }).count(), 0);
  assert.match(await page.getByRole("link", { name: "Members of Menon family" }).getAttribute("href"), /\/orgs\/home\/settings\/members$/);
  await check(page, "delete-hand-over");
  await page.context().close();

  const off = await visit(PAGES.account, {}, { "auth/account/deletion": 404 });
  await off.getByText("Session", { exact: true }).waitFor();
  assert.equal(await off.getByText(/Delete account/).count(), 0);
  await off.goto(PAGES["delete-public"]);
  await off.getByRole("heading", { level: 1, name: "Not possible yet" }).waitFor();
  await off.context().close();
});

test("in a workspace that goes on, the storage is not theirs, and the page says who can open what stays there", async () => {
  const club = { email: "asha@example.com", undoDays: 0, storage: [], encryptedLibraries: 0, workspaces: [{ id: "org_2", slug: "club", name: "Hiking club", people: 4, what: "goes_on" }] };
  const page = await visit(PAGES.delete, { viewport: PHONE }, { "auth/account/deletion": club });
  await page.getByText("Files left on the storage of Hiking club").waitFor();
  assert.equal(await page.getByText(/your own storage|Your subscription ends|Nothing on your storage/).count(), 0);
  await check(page, "delete-goes-on");
  await page.getByRole("radio", { name: /Delete them too/ }).check();
  assert.equal(await page.getByText("Files left on the storage of Hiking club").count(), 0);
  await page.context().close();
});

test("how photos are shown is chosen here and holds on the photos", async () => {
  const page = await visit(PAGES.photos);
  const size = page.getByRole("slider", { name: "Size of photos" });
  const before = await size.getAttribute("aria-valuetext");
  await size.focus();
  await page.keyboard.press("ArrowRight");
  assert.notEqual(await size.getAttribute("aria-valuetext"), before);
  await page.getByRole("button", { name: "Bottom" }).click();
  await page.getByRole("switch", { name: "Show each month under its name" }).click();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("pixelroll.photos.wall"))), { names: true, newestLast: true, wide: 1 });
  await page.reload();
  await page.getByRole("switch", { name: "Show each month under its name", checked: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Bottom" }).getAttribute("aria-pressed"), "true");
  await page.goto(`${AT}/photos`);
  await page.locator("[data-look]").waitFor();
  await page.getByRole("heading", { level: 2 }).first().waitFor();
});
