// The menu (PXD-13): four places, one line about storage, and everything else
// behind Settings; and how far the first things somebody wants are from home.
//   SCENE=demo PHOTOS=12 SOLO_MODE=false, freshly started
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, CONSOLE, DESKTOP, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const say = async (method, path, body) => (await (await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()).data;
const change = (page, what, fn) => page.route(what, async (r) => {
  if (r.request().method() !== "GET") return r.continue();
  const real = await r.fetch();
  const body = await real.json();
  return r.fulfill({ response: real, json: { ...body, data: fn(body.data) } });
});
const HEALTH = /\/storage\/health$/;
const CONNECTIONS = /\/storage\/connections(\?.*)?$/;
const PLACES = ["Home", "Photos", "Albums", "Sharing"];

let browser;
before(async () => {
  browser = await chromium.launch();
  const photos = await say("POST", "/photos/search", { limit: 5 });
  await say("POST", "/photos/albums", { name: "Lisbon", assetIds: photos.map((a) => a.id) });
});
after(() => browser.close());

const home = async (how, prepare = async () => undefined) => {
  const page = await open(browser, how);
  await prepare(page);
  await page.goto(`${AT}/home`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await settle(page);
  return page;
};
const fine = async (page) => assert.deepEqual([...(await faults(page)), ...page.problems.splice(0)], []);

test("the menu holds four places, the same on a phone, and nothing hides in a drawer", async () => {
  const wide = await home();
  assert.deepEqual(await wide.getByRole("navigation", { name: "Main" }).getByRole("link").allInnerTexts(), PLACES);
  assert.deepEqual(await wide.getByRole("navigation", { name: "Storage and settings" }).getByRole("link").count(), 2);
  assert.equal(await wide.getByRole("button", { name: /^Workspace/ }).count(), 0, "there is only one to be in");
  await fine(wide);
  const phone = await home({ viewport: PHONE, theme: "dark" });
  assert.deepEqual(await phone.getByRole("navigation", { name: "Primary" }).getByRole("link").allInnerTexts(), PLACES);
  assert.equal(await phone.getByRole("button", { name: /menu|navigation/i }).count(), 0);
  for (const name of ["Search", "Settings"]) assert.ok(await phone.getByRole("banner").getByRole("link", { name }).isVisible());
  await fine(phone);
});

/** From home, counting each press. Typing and choosing a file are not presses. */
const TASKS = {
  "upload photos": [1, async (page, press) => {
    await Promise.all([page.waitForEvent("filechooser"), press(page.getByRole("button", { name: "Upload" }))]);
  }],
  "find a photo": [1, async (page, press) => {
    const field = page.getByRole("searchbox", { name: "Search your photos" });
    if (await field.count()) {
      await press(field);
      await page.keyboard.type("ridge");
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/search\?q=ridge$/);
    } else await press(page.getByRole("banner").getByRole("link", { name: "Search" }));
    await page.getByRole("heading", { level: 1, name: "Search" }).waitFor();
  }],
  "connect storage": [2, async (page, press, phone) => {
    if (phone) {
      await press(page.getByRole("link", { name: "All storage" }));
    } else await press(page.getByTestId("storage-line"));
    await press(page.getByRole("link", { name: "Add storage" }));
    await page.getByLabel("Find a service").waitFor();
  }],
  "invite a person": [2, async (page, press) => {
    await press(page.getByRole("link", { name: "Sharing", exact: true }));
    await press(page.getByRole("link", { name: "Invite" }));
    await page.getByRole("dialog").getByRole("button", { name: "Make link" }).waitFor();
    await page.waitForFunction(() => !location.search);
  }],
  "share an album": [2, async (page, press) => {
    await press(page.getByRole("link", { name: "Sharing", exact: true }));
    await press(page.getByRole("button", { name: "Share an album" }));
    await settle(page);
    await fine(page);
    // Which one is the person's to say; then it asks with whom.
    await page.getByRole("dialog").getByRole("link", { name: "Lisbon" }).click();
    await page.getByRole("dialog", { name: "Share this album" }).waitFor();
  }],
};
for (const [task, [most, go]] of Object.entries(TASKS))
  test(`from home to where one can ${task}: ${most} or fewer`, async () => {
    for (const viewport of [DESKTOP, PHONE]) {
      const page = await home({ viewport });
      let n = 0;
      await go(page, async (what) => (n++, what.click()), viewport === PHONE);
      assert.ok(n <= most, `${n} at ${viewport.width}`);
      await settle(page);
      await fine(page);
      await page.context().close();
    }
  });

test("everything that left the menu is on the page of settings, and opens", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/settings`);
  await page.getByRole("heading", { level: 1, name: "Settings" }).waitFor();
  const main = page.getByRole("main");
  await main.getByRole("link", { name: /^Storage/ }).waitFor();
  const links = await main.getByRole("link").evaluateAll((all) => all.map((a) => [a.innerText.split("\n")[0], a.getAttribute("href")]));
  assert.deepEqual(links.map(([name]) => name), ["Storage", "People", "Import", "Libraries", "AI", "Apps", "General", "Notifications", "Billing & plan", "Config", "Profile", "Security activity"]);
  for (const [name, href] of links) {
    const answer = await page.goto(`${CONSOLE}${href}`);
    assert.equal(answer.status(), 200, name);
    await page.getByRole("heading", { level: 1 }).waitFor();
    // Where one is, and the way back.
    if (name !== "Storage") assert.equal(await page.getByRole("navigation", { name: "Storage and settings" }).getByRole("link", { name: "Settings" }).getAttribute("aria-current"), "page", name);
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Settings" }).click();
    await page.waitForURL(`${AT}/settings`);
  }
});

test("settings: light and dark, on a phone and at 320 px", async () => {
  for (const how of [{}, { theme: "dark" }, { viewport: PHONE, theme: "dark" }, { viewport: { width: 320, height: 640 } }]) {
    const page = await open(browser, how);
    await page.goto(`${AT}/settings`);
    await page.getByRole("main").getByText(/^All safe/).waitFor();
    await settle(page);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0);
    await fine(page);
    await page.context().close();
  }
  const page = await open(browser);
  await page.goto(`${AT}/settings`);
  await page.getByRole("button", { name: "Dark mode" }).click();
  await page.getByRole("button", { name: "Light mode" }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains("dark")));
});

test("the line about storage says how it is, and never safe where that is not known", async () => {
  const replicas = (over) => (h) => ({ ...h, replicas: { lost: 0, lastCopy: 0, underReplicated: 0, ...over } });
  const cases = [
    [(p) => p.route(HEALTH, (r) => (r.request().method() === "OPTIONS" ? r.continue() : r.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" }, json: { error: { code: "internal_error", message: "raw", details: {}, requestId: "r" } } }))), /Could not be checked/],
    [(p) => change(p, HEALTH, replicas({ lost: 1 })), /Storage needs you/],
    [(p) => change(p, CONNECTIONS, () => []), /^\s*No storage\s*$/],
    [async () => undefined, /All safe/],
  ];
  for (const [prepare, says] of cases) {
    const page = await home({}, prepare);
    const line = page.getByTestId("storage-line");
    await line.filter({ hasText: says }).waitFor();
    if (says.test("No storage")) assert.equal(await line.locator("span").last().evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; }), 1, "on one line");
    if (!says.test("All safe")) assert.doesNotMatch(await line.innerText(), /safe/i);
    await fine(page);
    await line.click();
    await page.waitForURL(`${AT}/storage`);
    assert.equal(await line.getAttribute("aria-current"), "page");
    await page.context().close();
  }
});

test("until the check has answered, neither the menu nor the settings say safe", async () => {
  for (const at of ["home", "settings"]) {
    const page = await open(browser);
    let answer;
    await page.route(HEALTH, (r) => (r.request().method() === "OPTIONS" ? r.continue() : void (answer = () => r.continue())));
    await page.goto(`${AT}/${at}`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    for (let i = 0; i < 50 && !answer; i++) await page.waitForTimeout(100);
    assert.ok(answer, "it was asked");
    await page.waitForTimeout(500);
    assert.equal(await page.getByTestId("storage-line").innerText(), "Storage", at);
    assert.equal(await page.getByText(/safe/i).count(), 0, at);
    await answer();
    await page.getByTestId("storage-line").filter({ hasText: /All safe/ }).waitFor();
    await page.context().close();
  }
});

test("where there is no storage, photos lead to it", async () => {
  const page = await open(browser);
  await change(page, CONNECTIONS, () => []);
  await change(page, /\/photos\/timeline\/buckets(\?.*)?$/, () => []);
  await page.goto(`${AT}/photos`);
  await page.getByRole("link", { name: "Connect storage" }).click();
  await page.waitForURL(`${AT}/storage/new`);
});

test("by keyboard: the search field, the palette to a page that is not in the menu, and import beside upload", async () => {
  const page = await home();
  await page.getByRole("button", { name: "Find a page" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("combobox").fill("libraries");
  await page.keyboard.press("Enter");
  await page.waitForURL(`${AT}/libraries`);
  await page.goto(`${AT}/photos`);
  await page.getByRole("main").getByRole("link", { name: "Import" }).click();
  await page.waitForURL(`${AT}/import`);
  await page.goto(`${AT}/search`);
  await page.getByRole("heading", { level: 1, name: "Search" }).waitFor();
  assert.equal(await page.getByRole("searchbox").count(), 1, "not two fields for one thing");
});
