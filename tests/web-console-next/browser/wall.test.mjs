// The wall of photos as on the phones: its sizes, and one wall or a name for
// each month (PXD-14).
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

test("in one wall, going to a month and choosing from one month into the next work as before", async () => {
  const page = await open(browser, { viewport: { width: 700, height: 500 } });
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  const picker = page.getByRole("combobox", { name: "Go to a month" });
  await picker.click();
  const names = await page.getByRole("option").allInnerTexts();
  await page.getByRole("option").nth(1).click();
  await page.waitForFunction((n) => document.querySelector('[aria-label="Go to a month"]').textContent.includes(n), names[1]);
  await page.locator('[data-active="true"]').focus();
  await page.keyboard.press("Shift+ArrowLeft");
  await page.getByRole("region", { name: "Chosen photos" }).getByText("2 photos").waitFor();
  assert.deepEqual(page.problems, []);
});
