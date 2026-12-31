// Cleaning up, and albums of journeys (PXF-5). What is offered is given to the
// page here, with photos of the library; what is done with it, the API does.
//   PHOTOS=24     SHOTS=<folder> for pictures
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, DESKTOP, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const call = async (method, path, body) => {
  const r = await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = await r.json();
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(json)}`);
  return json.data;
};
let browser, photos;
before(async () => {
  browser = await chromium.launch();
  photos = (await call("POST", "/photos/search", {})).filter((a) => a.kind === "image" && !a.trashedAt);
  assert.ok(photos.length >= 12);
});
after(() => browser.close());

const cors = { "access-control-allow-origin": "*" };
const give = (page, path, answer) =>
  page.route(new RegExp(`/v1/organizations/[^/]+/photos/${path}(\\?.*)?$`), async (r) => {
    if (r.request().method() === "OPTIONS") return r.continue();
    const data = await answer();
    return data === null ? r.fulfill({ status: 404, headers: cors, json: { error: { code: "not_found", message: "raw", details: {}, requestId: "r" } } }) : r.fulfill({ headers: cors, json: { data, meta: { requestId: "r", cursor: null } } });
  });
const picture = async (page, name) => {
  await settle(page);
  // At its end what floats lies over nothing.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(250);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tidy-${name}.png`, fullPage: true });
  assert.deepEqual([...(await faults(page)), ...page.problems.splice(0)], [], name);
};
const inTrash = async () => (await call("GET", "/photos/trash")).map((a) => a.id).sort();

test("cleaning up: only of copies is anything ticked, what is ticked goes to the trash, and Undo brings it back", async () => {
  for (const [look, how] of [["wide", { viewport: DESKTOP }], ["phone", { viewport: PHONE, theme: "dark" }]]) {
    const page = await open(browser, how);
    const [best, copy, ...shots] = photos.slice(0, 6);
    const kept = new Set();
    // As the server answers: without what is in the trash or was kept.
    await give(page, "cleanup", async () => {
      const gone = new Set([...(await inTrash()), ...kept]);
      const screenshots = shots.filter((a) => !gone.has(a.id));
      const copies = gone.has(copy.id) ? [] : [{ best, others: [copy] }];
      return { copies, screenshots, count: copies.length + screenshots.length };
    });
    page.on("request", (r) => {
      if (r.method() !== "POST" || !r.url().endsWith("/cleanup:keep")) return;
      const { assetIds, keep } = r.postDataJSON();
      for (const id of assetIds) keep ? kept.add(id) : kept.delete(id);
    });
    await page.goto(`${AT}/photos/cleanup`);
    await page.getByText("5 to look through").waitFor();
    assert.equal(await page.getByRole("link", { name: "Cleanup" }).getAttribute("aria-current"), "page");
    const ticked = () => page.getByRole("checkbox", { checked: true }).count();
    assert.equal(await ticked(), 1);
    await page.getByText("Stays", { exact: true }).waitFor();
    await picture(page, `cleanup-${look}`);

    const shown = page.getByRole("region", { name: "Screenshots" });
    await shown.getByRole("checkbox").first().click();
    await shown.getByRole("button", { name: /^Look closer/ }).nth(1).click();
    await page.getByRole("dialog").locator("img").waitFor();
    await picture(page, `closer-${look}`);
    await page.keyboard.press("Escape");
    assert.equal(await ticked(), 2, "looking closer ticks nothing");

    await page.getByRole("button", { name: "Move 2 photos to the trash" }).click();
    await page.getByText("3 to look through").waitFor();
    assert.deepEqual(await inTrash(), [copy.id, shots[0].id].sort());
    assert.equal(await ticked(), 0);
    assert.equal(await page.getByRole("button", { name: /to the trash$/ }).count(), 0);
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByText("5 to look through").waitFor();
    assert.deepEqual(await inTrash(), []);

    // Those that are not ticked were looked at: they stay, for the server too.
    await shown.getByRole("button", { name: "Select all" }).click();
    await shown.getByRole("checkbox").nth(0).click();
    await shown.getByRole("button", { name: "Keep the other one" }).click();
    await page.getByText("It stays, and won’t come up again").first().waitFor();
    await page.getByText("4 to look through").waitFor();
    assert.deepEqual([...kept], [shots[0].id]);
    await page.getByRole("button", { name: "Undo" }).last().click();
    await page.getByText("5 to look through").waitFor();

    // Of copies the one that stays anyway is kept too: otherwise it would come up in the place of the others.
    await page.getByRole("button", { name: "Keep all of these" }).click();
    await page.getByText("4 to look through").waitFor();
    assert.deepEqual([...kept].sort(), [best.id, copy.id].sort());
    await page.getByRole("button", { name: "Undo" }).last().click();
    await page.getByText("5 to look through").waitFor();
    assert.deepEqual([...kept], [best.id]);
    await page.context().close();
  }
});

test("nothing to clean up says so, and what is looked for", async () => {
  const page = await open(browser);
  // The server's own answer.
  await page.goto(`${AT}/photos/cleanup`);
  await page.getByRole("heading", { name: "Nothing to clean up" }).waitFor();
  await picture(page, "cleanup-none");
  await page.context().close();
});

test("a journey: offered among the albums, made into one without what was taken out, and not offered again", async () => {
  for (const [look, how] of [["wide", { viewport: DESKTOP, theme: "dark" }], ["phone", { viewport: PHONE }]]) {
    const page = await open(browser, how);
    const of = photos.slice(0, 9);
    const maybe = photos.slice(9, 11);
    const trip = { firstDay: "2026-11-10", lastDay: "2026-11-14", town: "Munnar", countries: ["IN"], count: of.length, cover: of[4] };
    const other = { ...trip, firstDay: "2026-05-30", lastDay: "2026-06-02", town: null, countries: ["PT", "ES"], cover: of[1] };
    let answered = false;
    await give(page, "trips", () => (answered ? [other] : [trip, other]));
    await give(page, "trips/2026-11-10/2026-11-14", () => (answered ? null : { ...trip, assetIds: of.map((a) => a.id), assets: of, maybe }));
    page.on("response", (r) => { if (r.request().method() === "POST" && r.url().endsWith("/trips:answer") && r.ok()) answered = r.request().postDataJSON().answered; });

    await page.goto(`${AT}/albums`);
    const card = page.getByRole("region", { name: "A trip" });
    await card.getByRole("link", { name: /5 days in Munnar\s*9 photos\. Make an album\?/ }).waitFor();
    await picture(page, `trip-card-${look}`);
    await card.getByRole("link", { name: "1 more trip" }).click();
    await page.getByRole("heading", { name: "Trips", level: 1 }).waitFor();
    await page.getByRole("link", { name: /4 days in Portugal and Spain/ }).waitFor();
    await picture(page, `trips-${look}`);

    await page.getByRole("link", { name: /5 days in Munnar/ }).click();
    await page.getByRole("heading", { name: "5 days in Munnar" }).waitFor();
    await page.getByText("10 – 14 November 2026").waitFor();
    assert.equal(await page.getByLabel("Album name").inputValue(), "Munnar, November 2026");
    await page.getByRole("region", { name: "Photos of this trip" }).getByRole("checkbox").first().click();
    await page.getByRole("region", { name: "Maybe" }).getByRole("checkbox").first().click();
    await picture(page, `trip-${look}`);

    await page.getByRole("button", { name: "No album of this trip" }).click();
    await page.getByText("No album, and you won’t be asked again").first().waitFor();
    await card.getByRole("link", { name: /4 days in Portugal and Spain/ }).waitFor();
    await page.getByRole("button", { name: "Undo" }).click();
    await card.getByRole("link", { name: /5 days in Munnar/ }).click();

    await page.getByLabel("Album name").fill(`Tea ${look}`);
    await page.getByRole("region", { name: "Photos of this trip" }).getByRole("checkbox").first().click();
    await page.getByRole("region", { name: "Maybe" }).getByRole("checkbox").first().click();
    await page.getByRole("button", { name: "Make album with 9 photos" }).click();
    await page.getByRole("heading", { name: `Tea ${look}`, level: 1 }).waitFor();
    assert.equal(answered, true);
    const album = (await call("GET", "/photos/albums")).find((a) => a.name === `Tea ${look}`);
    assert.equal(album.assetCount, 9);
    // Its page is gone too, for whoever kept the address.
    await page.goto(`${AT}/photos/trips/2026-11-10_2026-11-14`);
    await page.getByRole("heading", { name: "This trip is not offered any more" }).waitFor();
    assert.deepEqual(page.problems, []);
    await page.context().close();
  }
});
