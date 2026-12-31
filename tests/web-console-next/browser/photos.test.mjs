// The timeline and one photo large, end to end in a browser (PXC-7).
//   SCENE=demo PHOTOS=40, freshly started
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, PHONE, act, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const call = async (method, path, body, who = "usr_owner") => {
  const r = await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return (await r.json()).data;
};
const month = new Date().toISOString().slice(0, 7);
const newest = async () => call("GET", `/photos/timeline/buckets/${month}`);
const tiles = (page) => page.locator("[data-photo^=ast_]");
const openId = (page) => new URL(page.url()).searchParams.get("photo");
const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute("data-photo"));

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

test("by keyboard alone: through the photos, one large, the next, and back to where it was", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const all = await newest();
  await page.locator('[data-active="true"]').focus();
  assert.equal(await focused(page), all[0].id);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  const columns = Number(await page.getByRole("grid").getAttribute("aria-colcount"));
  assert.equal(await focused(page), all[1 + columns].id);
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  assert.equal(openId(page), all[1 + columns].id);
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction((id) => location.search.includes(id), all[2 + columns].id);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.waitForFunction((id) => document.activeElement?.getAttribute("data-photo") === id, all[2 + columns].id);
  assert.equal(openId(page), null);
  await page.keyboard.press("Control+End");
  await page.waitForFunction(() => window.scrollY > 200 && document.activeElement?.hasAttribute("data-photo"));
  assert.deepEqual(page.problems, []);
});

test("a link to a photo opens it, with those around it; Back closes one opened from the list", async () => {
  const all = await newest();
  const page = await open(browser);
  await page.goto(`${AT}/photos?photo=${all[6].id}`);
  await page.getByRole("button", { name: "Next photo" }).click();
  await page.waitForFunction((id) => location.search.includes(id), all[7].id);
  await page.getByRole("button", { name: "Back to the list" }).click();
  await tiles(page).nth(2).click();
  await page.getByRole("dialog").waitFor();
  await page.goBack();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.match(page.url(), /\/photos$/);
  await page.goto(`${AT}/photos?photo=ast_01AAAAAAAAAAAAAAAAAAAAAAAA`);
  await page.getByText("Could not find this photo").waitFor();
});

test("photos chosen together go to the trash, come back with Undo, and only a yes deletes them", async () => {
  const all = await newest();
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  await tiles(page).nth(1).click();
  await tiles(page).nth(3).click({ modifiers: ["Shift"] });
  const bar = page.getByRole("region", { name: "Chosen photos" });
  await bar.getByText("3 photos").waitFor();
  await bar.getByRole("button", { name: "Move to trash" }).click();
  await page.getByText("3 photos moved to the trash").first().waitFor();
  assert.equal((await call("GET", "/photos/trash")).length, 3);
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByText("3 photos restored").first().waitFor();
  assert.equal((await call("GET", "/photos/trash")).length, 0);
  await page.locator(`[data-photo="${all[1].id}"]`).waitFor();

  await call("POST", "/photos/assets:trash", { assetIds: [all[1].id, all[2].id] });
  await page.goto(`${AT}/photos/trash`);
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  await tiles(page).first().click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  const ask = page.getByRole("dialog", { name: "Delete this photo for good?" });
  await ask.getByText(/cannot be undone.*\.photos\/trash.*within 7 days/).waitFor();
  await ask.getByRole("checkbox", { name: "Delete the files from my storage now" }).click();
  await ask.getByText(/a bin of its own/).waitFor();
  assert.equal(await ask.getByText(/within 7 days/).count(), 0);
  await ask.getByRole("button", { name: "Cancel" }).click();
  assert.equal((await call("GET", "/photos/trash")).length, 2);
  await page.getByRole("button", { name: "Delete for good" }).click();
  await ask.getByRole("button", { name: "Delete for good" }).click();
  await page.getByText("1 photo deleted").first().waitFor();
  await page.getByRole("button", { name: "Restore all" }).click();
  await page.getByText("The trash is empty").waitFor();
  assert.deepEqual(page.problems, []);
});

test("a photo's heart, words, place and tags are what the API then says", async () => {
  const all = await newest();
  const page = await open(browser);
  await page.goto(`${AT}/photos?photo=${all[4].id}`);
  const view = page.getByRole("dialog").first();
  await view.getByRole("button", { name: "Add to favourites" }).click();
  await view.getByRole("button", { name: "Remove from favourites" }).waitFor();
  await view.getByRole("button", { name: "Show details" }).click();
  // Each copy, where it is, and when it was last seen whole: as the API has it.
  const copies = view.getByRole("region", { name: "Copies" });
  await copies.getByText("2 of 2 copies").waitFor();
  const { connections } = await act("state");
  const names = Object.fromEntries(Object.values(connections).map((c) => [c.id, c.label]));
  const { replicas } = (await call("GET", `/photos/assets/${all[4].id}`)).details;
  assert.deepEqual(await copies.getByRole("link").allInnerTexts(), replicas.map((r) => names[r.connectionId]));
  assert.equal(await copies.getByText(/^Good · checked \d+ \w+ \d{4}$/).count(), 2);
  await view.getByRole("button", { name: "Edit date and details" }).click();
  const form = page.getByRole("dialog", { name: "Edit date and details" });
  await form.getByLabel("Title").fill('<img src=x onerror="alert(1)">');
  await form.getByLabel("Place").fill("somewhere");
  await form.getByRole("button", { name: "Save" }).click();
  await form.getByText("Enter latitude and longitude, as in 27.7172, 85.3240.").waitFor();
  await form.getByLabel("Place").fill("38.7223, -9.1393");
  await form.getByRole("button", { name: "Save" }).click();
  await view.getByRole("heading", { name: '<img src=x onerror="alert(1)">' }).waitFor();
  await view.getByRole("button", { name: "Add tags" }).click();
  await page.getByLabel("New tag").fill("Places/Lisbon");
  await page.getByRole("dialog", { name: "Add tags" }).getByRole("button", { name: "Add tags" }).click();
  await view.getByRole("link", { name: "Places/Lisbon" }).waitFor();
  const now = await call("GET", `/photos/assets/${all[4].id}`);
  assert.equal(now.favourite, true);
  assert.deepEqual([now.details.place.lat, now.details.tags.map((t) => t.name)], [38.7223, ["Places/Lisbon"]]);
  await view.getByRole("link", { name: "Places/Lisbon" }).click();
  await page.waitForURL(/search\?tag=/);
  await tiles(page).first().waitFor();
  assert.equal(await tiles(page).count(), 1);
  assert.deepEqual(page.problems, []);
});

test("a locked photo leaves the timeline, and nobody else is shown it", async () => {
  const all = await newest();
  const page = await open(browser);
  await page.goto(`${AT}/photos?photo=${all[5].id}`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Lock" }).click();
  const ask = page.getByRole("dialog", { name: "Move this photo to Locked?" });
  await ask.getByText(/timeline, albums, links and search, for everybody.*the phone's own photos app still shows it/).waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "detached" });
  assert.match(page.url(), new RegExp(all[5].id));
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Lock" }).click();
  await ask.getByRole("button", { name: "Move to Locked" }).click();
  await page.waitForFunction((id) => !location.search.includes(id), all[5].id);
  await page.goto(`${AT}/photos/locked`);
  const it = page.locator(`[data-photo="${all[5].id}"]`);
  await it.waitFor();

  // Left for another tab, or a browser that opens its old tabs: a press brings them back.
  const show = page.getByRole("button", { name: "Show them" });
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.visibilityState;
  });
  await show.waitFor();
  assert.equal(await page.locator("[data-photo]").count(), 0);
  assert.deepEqual(await faults(page), []);
  await page.reload();
  await show.click();
  await it.waitFor();
  assert.equal(await show.count(), 0);
  // Ten minutes without a touch, also with one of them open.
  await page.clock.install();
  await page.goto(`${AT}/photos`);
  await page.goto(`${AT}/photos/locked`);
  await show.click();
  await it.click();
  await page.getByRole("button", { name: "More" }).waitFor();
  await page.clock.fastForward("08:00");
  await page.mouse.move(200, 200);
  await page.clock.fastForward("08:00");
  assert.equal(await show.count(), 0);
  await page.clock.fastForward("03:00");
  await show.waitFor();
  assert.equal(await page.locator("img[src^='blob:']").count(), 0);
  assert.deepEqual(page.problems, []);

  const other = await open(browser, { who: "usr_admin" });
  await other.goto(`${AT}/photos?photo=${all[5].id}`);
  await other.getByText("Could not find this photo").waitFor();
  await call("POST", "/photos/assets:update", { assetIds: [all[5].id], visibility: "timeline" });
});

test("a file uploaded again that is in the trash can be restored there and then", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC", "base64");
  const pick = () => page.getByTestId("upload-input").setInputFiles({ name: "Dot.png", mimeType: "image/png", buffer: png });
  await pick();
  await page.getByText("1 photo uploaded").waitFor();
  const { data } = await (await fetch(`${API}/v1/organizations/${ORG}/photos/search`, { method: "POST", headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: JSON.stringify({ filename: "Dot.png" }) })).json();
  await call("POST", "/photos/assets:trash", { assetIds: [data[0].id] });
  await pick();
  await page.getByText("1 photo is in the trash").waitFor();
  await page.getByRole("region", { name: "Uploads" }).getByRole("button", { name: "Restore" }).click();
  await page.getByText("1 photo restored").first().waitFor();
  assert.equal((await call("GET", `/photos/assets/${data[0].id}`)).trashedAt, null);
});

test("a video plays, and on a phone a swipe goes on", async () => {
  const video = (await call("POST", "/photos/search", { kinds: ["video"] }))[0];
  const page = await open(browser, { viewport: PHONE });
  await page.goto(`${AT}/photos?photo=${video.id}`);
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  const all = await newest();
  await page.goto(`${AT}/photos?photo=${all[0].id}`);
  await page.getByRole("button", { name: "Next photo" }).waitFor();
  await page.evaluate(() => {
    const el = document.querySelector("[role=dialog] [tabindex='-1']");
    const at = (type, x) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch", isPrimary: true, clientX: x, clientY: 400 }));
    at("pointerdown", 300);
    at("pointerup", 120);
  });
  await page.waitForFunction((id) => location.search.includes(id), all[1].id);
  assert.deepEqual(page.problems, []);
});

test("when the API does not answer, the page says so and can be tried again", async () => {
  const page = await open(browser);
  let down = true;
  await page.route("**/photos/timeline/buckets?**", (r) => (down ? r.abort() : r.continue()));
  await page.goto(`${AT}/photos`);
  await page.getByText("Could not load photos").waitFor();
  down = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await tiles(page).first().waitFor();
  await act("state");
});

test("a press on a photo counts also when its picture comes in between down and up", async () => {
  const page = await open(browser);
  let come;
  const wait = new Promise((r) => (come = r));
  await page.route(/\/thumbnail/, async (r) => (await wait, r.continue()));
  await page.goto(`${AT}/photos`);
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  const photo = tiles(page).first();
  await photo.waitFor();
  assert.equal(await photo.locator("img").count(), 0);
  const box = await photo.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  come();
  await photo.locator("img").waitFor();
  await page.mouse.up();
  await page.getByRole("region", { name: "Chosen photos" }).getByText("1 photo").waitFor();
  assert.deepEqual(page.problems, []);
});

test("a photo whose picture is still being made says so, to a screen reader too", async () => {
  const page = await open(browser);
  await page.route(/\/timeline\/buckets\/\d{4}-/, async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    return r.fulfill({ response: res, json: { ...j, data: j.data.map((a, i) => (i === 0 ? { ...a, thumbnail: "pending" } : a)) } });
  });
  await page.goto(`${AT}/photos`);
  await page.getByRole("button", { name: /^Photo, .*, getting ready$/ }).first().waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
});
