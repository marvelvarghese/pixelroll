// The wall of photos as on the phones: its sizes, and one wall or a name for
// each month (PXD-14); the card from the left with years, months, filters and
// Sort by (PXD-15).
//   SCENE=demo PHOTOS=40, freshly started
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const tiles = (page) => page.locator("[data-photo^=ast_]");
const across = async (page) => Number(await page.getByRole("grid").getAttribute("aria-colcount"));
const until = (page, n) => page.waitForFunction((want) => document.querySelector("[role=grid]").getAttribute("aria-colcount") === String(want), n);
const middle = (page) => page.evaluate(() => {
  const at = (x, y) => document.elementFromPoint(x, y)?.closest("[data-photo]")?.getAttribute("data-photo");
  return at(innerWidth / 2 + 3, innerHeight / 2 + 3);
});

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

test("Ctrl and the wheel, + and -, and the buttons go through five sizes, and the browser keeps the last", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const first = await across(page);
  await page.getByRole("button", { name: "Smaller photos" }).click();
  await page.waitForFunction((n) => Number(document.querySelector("[role=grid]").getAttribute("aria-colcount")) > n, first);
  await page.getByRole("button", { name: "Larger photos" }).click();
  await until(page, first);

  const box = await tiles(page).nth(first + 1).boundingBox();
  const under = await tiles(page).nth(first + 1).getAttribute("data-photo");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.waitForFunction((n) => Number(document.querySelector("[role=grid]").getAttribute("aria-colcount")) < n, first);
  await page.keyboard.up("Control");
  assert.ok(await page.locator(`[data-photo="${under}"]`).isVisible());
  assert.equal(await page.evaluate(() => visualViewport.scale), 1);

  await page.locator('[data-active="true"]').focus();
  await page.waitForTimeout(300);
  for (let i = 0; i < 6; i++) await page.keyboard.press("-");
  await settle(page);
  const many = await across(page);
  assert.ok(many > first);
  assert.equal(await page.getByRole("button", { name: "Smaller photos" }).isDisabled(), true);
  assert.ok(await page.evaluate(() => document.activeElement?.hasAttribute("data-photo")));
  // Small photos touch.
  const [a, b] = [await tiles(page).nth(0).boundingBox(), await tiles(page).nth(1).boundingBox()];
  assert.ok(Math.abs(a.x + a.width - b.x) < 0.1);
  assert.deepEqual(await faults(page), []);
  await page.reload();
  await tiles(page).first().waitFor();
  assert.equal(await across(page), many);
  assert.deepEqual(page.problems, []);
});

test("two fingers on a phone: the photo between them stays between them, and the page itself is not scaled", async () => {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await open(browser, { viewport: PHONE, reducedMotion });
    await page.goto(`${AT}/photos`);
    await tiles(page).first().waitFor();
    await settle(page);
    assert.equal(await across(page), 3);
    await page.evaluate(() => window.scrollBy(0, 300));
    await page.waitForTimeout(200);
    const held = await middle(page);
    assert.ok(held);
    const cdp = await page.context().newCDPSession(page);
    const fingers = (apart) => [{ x: PHONE.width / 2 + 3 - apart / 2, y: PHONE.height / 2 + 3, id: 1 }, { x: PHONE.width / 2 + 3 + apart / 2, y: PHONE.height / 2 + 3, id: 2 }];
    const pinch = async (from, to) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(from) });
      for (let i = 1; i <= 12; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(from + ((to - from) * i) / 12) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(400);
    };
    await pinch(80, 260);
    assert.equal(await across(page), 1);
    assert.equal(await middle(page), held);
    await pinch(200, 60);
    assert.equal(await across(page), 3);
    assert.equal(await middle(page), held);
    // A little is not meant.
    await pinch(100, 108);
    assert.equal(await across(page), 3);
    assert.equal(await page.evaluate(() => visualViewport.scale), 1);
    assert.equal(await page.evaluate(() => document.querySelector("[role=grid]").style.transform), "");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.deepEqual(page.problems, []);
  }
});

test("one wall at first; with the names of months on, each month is under its own", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  assert.equal(await page.getByRole("rowheader").count(), 0);
  const first = await tiles(page).first().getAttribute("data-photo");
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: "Larger photos" }).click();
  // The menu stays for the next step.
  await page.getByRole("menuitemcheckbox", { name: "Names of months" }).click();
  await page.getByRole("rowheader").first().waitFor();
  assert.equal(await tiles(page).first().getAttribute("data-photo"), first);
  await page.reload();
  await page.getByRole("rowheader").first().waitFor();
  assert.deepEqual(page.problems, []);
});

test("the card from the left: years lead to months and months to photos, and Back goes the same way", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const button = page.getByRole("button", { name: /Years, months and filters/ });
  const card = page.getByRole("dialog", { name: "Years, months and filters" });
  await button.click();
  await card.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "radio");
  assert.deepEqual(await faults(page), []);
  // Escape, a press beside it and Back close it, and one is where one was.
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-haspopup") === "dialog");
  await button.click();
  await page.mouse.click(1000, 500);
  await card.waitFor({ state: "detached" });
  await button.click();
  await card.waitFor();
  await page.goBack();
  await card.waitFor({ state: "detached" });
  assert.match(page.url(), /\/photos$/);

  await button.click();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\?view=years&at=/);
  const years = page.locator("a[data-time]");
  await years.first().waitFor();
  assert.match(await years.first().innerText(), /^20\d\d\s+\d+ photos$/);
  await settle(page);
  assert.equal(await years.first().locator("img").count(), 1);
  assert.deepEqual(await faults(page), []);
  const year = await years.nth(1).getAttribute("data-time");
  await years.nth(1).click();
  await page.waitForURL(new RegExp(`view=months&at=${year}`));
  await page.getByRole("heading", { name: year }).waitFor();
  const month = page.locator(`a[data-time^="${year}-"]`).first();
  const id = await month.getAttribute("data-time");
  assert.deepEqual(await faults(page), []);
  await month.click();
  await page.waitForURL(new RegExp(`photos\\?at=${id}`));
  await tiles(page).first().waitFor();
  await page.waitForFunction(() => scrollY > 0);
  await page.goBack();
  await page.waitForURL(/view=months/);
  // A link leads to the same place.
  const other = await open(browser);
  await other.goto(`${AT}/photos?at=${id}`);
  await other.waitForFunction(() => scrollY > 0);
  assert.deepEqual([...page.problems, ...other.problems], []);
});

test("Favourites and Videos, alone and together; the page says which are on, also when nothing is left", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const button = page.getByRole("button", { name: /Years, months and filters/ });
  const all = await page.getByText(/^\d+ photos$/).first().innerText();
  await button.click();
  await page.getByRole("switch", { name: "Videos" }).click();
  await page.waitForURL(/only=videos/);
  await page.waitForFunction((was) => ![...document.querySelectorAll("p")].some((p) => p.textContent === was), all);
  // The card stays, so that the change is seen behind it.
  await page.getByRole("switch", { name: "Favourites" }).click();
  await page.getByText("No favourite videos yet").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.match(await button.innerText(), /Favourites, Videos/);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Show all photos" }).click();
  await page.getByText(all).first().waitFor();
  await page.goto(`${AT}/photos?view=months&only=videos`);
  await page.locator("a[data-time]").first().waitFor();
  assert.match(await button.innerText(), /Months\s+Videos/);
  assert.deepEqual(page.problems, []);
});

test("Sort by turns the wall round, opens it at the newest, and stays", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const newest = await tiles(page).first().getAttribute("data-photo");
  await page.getByRole("button", { name: /Years, months and filters/ }).click();
  await page.getByRole("button", { name: "Bottom" }).click();
  await page.keyboard.press("Escape");
  const last = async () => {
    await page.waitForFunction((id) => [...document.querySelectorAll("[data-photo^=ast_]")].at(-1)?.getAttribute("data-photo") === id, newest);
    await page.waitForFunction((id) => document.querySelector(`[data-photo="${id}"]`).getBoundingClientRect().bottom <= innerHeight, newest);
    assert.ok(await page.evaluate(() => scrollY > 200));
  };
  await last();
  await page.reload();
  await last();
  await page.locator(`[data-photo="${newest}"]`).click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction((id) => !location.search.includes(id), newest);
  assert.deepEqual(page.problems, []);
});

test("on a phone the card follows the finger from the left; a scroll does not bring it, and neither does the edge", async () => {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await open(browser, { viewport: PHONE, reducedMotion });
    await page.goto(`${AT}/photos`);
    await tiles(page).first().waitFor();
    await settle(page);
    const cdp = await page.context().newCDPSession(page);
    const drag = async (from, to, { hold = false, steps = 10 } = {}) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1], id: 1 }] });
      for (let i = 1; i <= steps; i++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from[0] + ((to[0] - from[0]) * i) / steps, y: from[1] + ((to[1] - from[1]) * i) / steps, id: 1 }] });
        await page.waitForTimeout(16);
      }
      if (!hold) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const card = page.getByRole("dialog", { name: "Years, months and filters" });
    const y = 700;
    await drag([60, y], [70, y - 200]);
    await drag([10, y], [250, y]);
    await page.waitForTimeout(300);
    assert.equal(await card.count(), 0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
    await drag([60, y], [190, y], { hold: true });
    if (reducedMotion === "no-preference") {
      const x = await card.evaluate((e) => e.getBoundingClientRect().left);
      assert.ok(x > -200 && x < 0, String(x));
      assert.notEqual(await page.evaluate(() => document.querySelector("[data-wall]").style.transform), "");
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 280, y, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForFunction(() => document.querySelector("[role=dialog]")?.getBoundingClientRect().left >= 0);
    await page.waitForTimeout(500);
    assert.deepEqual(await faults(page), []);
    await page.touchscreen.tap(360, 780);
    await card.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.querySelector("[data-wall]").style.transform), "");
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.match(page.url(), /\/photos$/);
    // Not far enough: back again.
    await drag([60, y], [120, y], { steps: 20 });
    await card.waitFor({ state: "detached" });
    assert.deepEqual(page.problems, []);
  }
});

test("in one wall, choosing from one line into the next works as before", async () => {
  const page = await open(browser, { viewport: { width: 700, height: 500 } });
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  await page.locator('[data-active="true"]').focus();
  await page.keyboard.press("Shift+ArrowDown");
  const columns = await across(page);
  await page.getByRole("region", { name: "Chosen photos" }).getByText(`${columns + 1} photos`).waitFor();
  assert.deepEqual(page.problems, []);
});
