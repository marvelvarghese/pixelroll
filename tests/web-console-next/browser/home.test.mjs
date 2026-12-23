// The page after signing in (PXD-7): each thing it can lead with, each part
// failing by itself, and what it never says.
//   SCENE=demo PHOTOS=24     SHOTS=<folder> for pictures
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, DESKTOP, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const at = (path) => new RegExp(`/v1/organizations/org_[0-9a-f]+/${path}(\\?.*)?$`);
const HEALTH = at("storage/health");
const CONNECTIONS = at("storage/connections");
const BUCKETS = at("photos/timeline/buckets");
const RECENT = at("photos/search");
const cors = { "access-control-allow-origin": "*" };
/** Changes what the API answered, or answers in its place. */
const change = (page, what, fn) => page.route(what, async (r) => {
  if (r.request().method() === "OPTIONS") return r.continue();
  const real = await r.fetch();
  const body = await real.json();
  return r.fulfill({ response: real, json: { ...body, data: fn(body.data) } });
});
const fail = (page, what, status = 500, code = "internal_error") => page.route(what, (r) => (r.request().method() === "OPTIONS" ? r.continue() : r.fulfill({ status, headers: cors, json: { error: { code, message: "raw words of the API", details: {}, requestId: "r" } } })));

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

const visit = async (how, prepare = async () => undefined) => {
  const page = await open(browser, how);
  await prepare(page);
  await page.goto(`${AT}/home`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  return page;
};
const lead = (page) => page.locator("[data-testid=lead]");
const check = async (page, name) => {
  await settle(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/home-${name}.png`, fullPage: true });
  assert.equal(await page.getByText("raw words of the API").count(), 0);
  assert.deepEqual([...(await faults(page)), ...page.problems.splice(0)], [], name);
};
const replicas = (over) => (h) => ({ ...h, replicas: { lost: 0, lastCopy: 0, underReplicated: 0, ...over } });

const CASES = {
  ok: [undefined, /Every photo has the copies it should have/, null],
  lost: [(p) => change(p, HEALTH, replicas({ lost: 1, lastCopy: 3 })), /photo has no good copy/, "1"],
  last_copy: [(p) => change(p, HEALTH, replicas({ lastCopy: 1212, underReplicated: 5 })), /photos are down to their last copy/, "1,212"],
  missing: [(p) => change(p, HEALTH, replicas({ underReplicated: 5 })), /photos should have another copy/, "5"],
  one_copy: [(p) => change(p, CONNECTIONS, (all) => all.filter((c) => c.role === "primary")), /Every photo has one copy, on one storage/, null],
  unknown: [(p) => change(p, HEALTH, (h) => ({ ...h, status: "degraded", connections: null, replicas: null, repairs: null })), /We could not check your copies just now/, null],
};
for (const [kind, [prepare, words, count]] of Object.entries(CASES)) {
  test(`leads with: ${kind}`, async () => {
    for (const [look, how] of [["wide", { viewport: DESKTOP }], ["phone", { viewport: PHONE, theme: "dark" }]]) {
      const page = await visit(how, prepare);
      await lead(page).getByText(words).waitFor();
      assert.equal(await lead(page).getAttribute("data-kind"), kind);
      assert.equal(await page.getByTestId("lead-count").count(), count ? 1 : 0);
      if (count) assert.equal((await page.getByTestId("lead-count").innerText()).trim(), count);
      await check(page, `${kind}-${look}`);
      await page.context().close();
    }
  });
}

test("a health that fails is not known, and is not called well or none", async () => {
  for (const break_ of [(p) => fail(p, HEALTH), (p) => fail(p, CONNECTIONS)]) {
    const page = await visit({}, break_);
    await lead(page).getByText("We could not check your copies just now").waitFor();
    const words = await lead(page).innerText();
    assert.doesNotMatch(words, /\b0\b|should have$|Every photo/);
    await check(page, "failed");
    await page.unroute(HEALTH);
    await page.unroute(CONNECTIONS);
    await page.getByRole("button", { name: "Check again" }).click();
    await lead(page).getByText("Every photo has the copies it should have").waitFor();
    await page.context().close();
  }
});

test("each part fails by itself", async () => {
  const page = await visit({ viewport: PHONE }, async (p) => {
    await fail(p, RECENT);
    await fail(p, at("photos/memories"));
    await fail(p, at("invitations"));
  });
  await page.getByText("Could not load your photos").waitFor();
  await page.getByText("Could not load this day in other years").waitFor();
  await page.getByText("There may be more: invitations could not be read just now.").waitFor();
  assert.equal(await lead(page).getAttribute("data-kind"), "ok");
  assert.ok(await page.getByText("Family R2").isVisible());
  await check(page, "partly");
});

test("a connection that needs a person is named, with the way to it", async () => {
  const page = await visit({}, async (p) => {
    await change(p, HEALTH, replicas({ lastCopy: 12 }));
    await change(p, CONNECTIONS, (all) => all.map((c) => (c.role === "backup" ? { ...c, breaker: "open", breakerReason: "auth" } : c.role === "primary" ? { ...c, nearlyFull: true, quotaUsed: 93e9, quotaTotal: 100e9 } : c)));
  });
  await lead(page).getByText(/Backblaze needs reconnecting/).waitFor();
  await page.getByText("Family R2 is nearly full", { exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: /Reconnect/ }).count(), 1, "it is asked once");
  await check(page, "attention");
  await page.getByRole("link", { name: "Reconnect Backblaze" }).click();
  await page.waitForURL(/\/storage\/con_/);
});

test("without storage it leads to storage; whoever may not add it is told who can", async () => {
  const none = async (p) => {
    await change(p, CONNECTIONS, () => []);
    await change(p, BUCKETS, () => []);
    await change(p, RECENT, () => []);
  };
  const page = await visit({ viewport: PHONE }, none);
  await page.getByRole("link", { name: "Choose storage" }).waitFor();
  assert.equal(await lead(page).count(), 0);
  await check(page, "new");
  const viewer = await visit({ who: "usr_viewer" }, none);
  await viewer.getByText("Ask an owner or admin of this workspace to do this.").first().waitFor();
  assert.equal(await viewer.getByRole("link", { name: "Choose storage" }).count(), 0);
  await check(viewer, "new-viewer");
});

test("with storage and no photos it leads to photos", async () => {
  const page = await visit({}, async (p) => {
    await change(p, BUCKETS, () => []);
    await change(p, RECENT, () => []);
  });
  await page.getByText("Storage is connected. Add photos from this browser, or let your phone send them.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Add photos" }).isVisible());
  await check(page, "no-photos");
});

test("a photo opens from it, by keyboard too, and Back comes back", async () => {
  const page = await visit({});
  const first = page.getByRole("list", { name: "Recent photos" }).getByRole("link").first();
  await first.waitFor();
  const name = await first.getAttribute("aria-label");
  await first.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/photos\?photo=ast_/);
  await page.getByRole("dialog").waitFor();
  assert.ok(name);
  await page.goBack();
  await page.waitForURL(`${AT}/home`);
});

test("320 px wide, and with a long name", async () => {
  const page = await visit({ viewport: { width: 320, height: 640 } }, (p) => change(p, CONNECTIONS, (all) => all.map((c) => ({ ...c, label: "The very long name of a storage that somebody gave it without a space_in_the_second_half_of_it" }))));
  await settle(page);
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
});
