// Every list in each of its states: empty, loading, an error, only part of it
// there, and not allowed (PXC-11). The states are made by answering the page's
// own requests; the pictures are for looking at:
//   SHOTS=<folder> node states.test.mjs      SCENE=demo PHOTOS=12
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, DESKTOP, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const at = (path) => new RegExp(`/v1/organizations/org_[0-9a-f]+/${path}(\\?.*)?$`);
const none = { data: [], meta: { requestId: "r", cursor: null } };
const refuse = (status, code) => ({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ error: { code, message: "raw words of the API", details: {}, requestId: "r" } }) });
const BUCKETS = at("photos/timeline/buckets");
const MONTH = at("photos/timeline/buckets/[0-9-]+");

/** `list`: what the page is of. `empty`: what it says without any. `part`: [another request, what is said of it, what is there all the same]. */
const LISTS = {
  photos: { path: "/photos", list: BUCKETS, empty: "No photos yet", part: [MONTH, "Could not load. Try again", "On this day"] },
  favourites: { path: "/photos/favourites", list: BUCKETS, empty: "No favourites yet" },
  archive: { path: "/photos/archive", list: BUCKETS, empty: "The archive is empty" },
  locked: { path: "/photos/locked", list: BUCKETS, empty: "No locked photos" },
  trash: { path: "/photos/trash", list: at("photos/trash"), empty: "The trash is empty" },
  cleanup: { path: "/photos/cleanup", list: at("photos/cleanup"), empty: "Nothing to clean up" },
  trips: { path: "/photos/trips", list: at("photos/trips"), empty: "No trips to look at" },
  found: { path: "/search?q=ridge", list: at("photos/search"), empty: "No photos found" },
  albums: { path: "/albums", list: at("photos/albums"), empty: "No albums yet" },
  sharing: { path: "/sharing", list: at("photos/shared-links"), empty: "No links", part: [at("photos/partners"), "Could not load your partners", "Links"] },
  people: { path: "/people", list: at("members"), part: [at("invitations"), "Could not load invitations", "Asha Menon (you)"] },
  storage: { path: "/storage", list: at("storage/connections"), empty: /storage/i, part: [at("storage/health"), "Could not load", "Family R2"] },
  pools: { path: "/storage/pools", list: at("storage/pools"), empty: "No pools yet" },
  transfers: { path: "/storage/transfers", list: at("storage/transfers"), empty: "No transfers" },
  agents: { path: "/storage/agents", list: at("storage/agents"), empty: "No computers paired yet" },
  policies: { path: "/storage/policies", list: at("storage/policies"), empty: "No policies yet" },
};

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

const wrong = {};
async function look(page, name, state) {
  await settle(page);
  const found = await faults(page);
  if (await page.getByText("raw words of the API").count()) found.push("the API's own words are shown");
  if (page.problems.length) found.push(...page.problems.splice(0));
  if (found.length) wrong[`${name}, ${state}`] = found;
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${state}.png` });
}
const shown = (page, text) => page.getByText(text).and(page.locator(":visible")).first().waitFor();

for (const [name, l] of Object.entries(LISTS)) {
  test(name, async (t) => {
    const run = async (state, how, answer, then) => {
      const page = await open(browser, how);
      const handle = (r) => (r.request().method() === "OPTIONS" ? r.continue() : answer(r));
      const target = state === "part" ? l.part[0] : l.list;
      await page.route(target, handle);
      await page.goto(`${AT}${l.path}`);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await then(page, async () => page.unroute(target, handle));
      await page.context().close();
    };
    await Promise.all([
      l.empty && run("empty", { viewport: DESKTOP }, (r) => r.fulfill({ json: none, headers: { "access-control-allow-origin": "*" } }), async (page) => (await shown(page, l.empty), look(page, name, "empty"))),
      run("loading", { viewport: PHONE }, () => undefined, async (page) => {
        await page.waitForTimeout(400);
        assert.equal(await page.locator("main [role=alert]").count(), 0);
        assert.ok(await page.locator("main [aria-busy=true], main [role=status]").count(), "something says that it is loading");
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-loading.png` });
      }),
      run("error", { viewport: PHONE, theme: "dark" }, (r) => r.fulfill(refuse(500, "internal_error")), async (page, well) => {
        await shown(page, /Could not load/);
        await look(page, name, "error");
        await well();
        await page.getByRole("button", { name: "Try again" }).first().click();
        await page.getByText(/Could not load/).first().waitFor({ state: "detached" });
      }),
      run("not allowed", { viewport: DESKTOP, theme: "dark" }, (r) => r.fulfill(refuse(403, "forbidden")), async (page) => {
        await shown(page, /You cannot see/);
        assert.equal(await page.locator("[role=alert]").filter({ hasText: /You cannot see/ }).getByRole("button", { name: "Try again" }).count(), 0, "asking again would not help");
        await look(page, name, "not-allowed");
      }),
      l.part && run("part", { viewport: DESKTOP }, (r) => r.fulfill(refuse(500, "internal_error")), async (page) => (await shown(page, l.part[1]), await shown(page, l.part[2]), look(page, name, "part"))),
    ]);
    t.diagnostic("done");
  });
}
test("none of these states has a fault that axe or the browser finds", () => assert.deepEqual(wrong, {}));
