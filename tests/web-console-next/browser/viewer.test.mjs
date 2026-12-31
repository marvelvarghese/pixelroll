// One photo large, moved by hand: it opens out of its square, turns, comes
// closer and is pulled down to be put away (PXD-17).
//   SCENE=demo PHOTOS=40, freshly started
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const tiles = (page) => page.locator("[data-photo^=ast_]");
const openId = (page) => new URL(page.url()).searchParams.get("photo");
const wide = PHONE.width;
let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

const start = async (how) => {
  const page = await open(browser, { viewport: PHONE, reducedMotion: "no-preference", ...how });
  await page.goto(`${AT}/photos`);
  await tiles(page).first().waitFor();
  await settle(page);
  return page;
};
/** What is seen of the photo now: its picture, as it is drawn. */
const seen = (page) =>
  page.evaluate(() => {
    const stage = document.querySelector("[data-stage]");
    const page = [...stage.firstElementChild.children].find((c) => !c.hasAttribute("aria-hidden"));
    const inner = page.firstElementChild;
    const r = inner.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, k: r.width / stage.clientWidth, slid: page.getBoundingClientRect().left };
  });
const fingers = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  return {
    async drag(from, to, { steps = 12, wait = 12, hold = false } = {}) {
      await send("touchStart", from);
      for (let i = 1; i <= steps; i++) {
        await send("touchMove", from.map(([x, y], n) => [x + ((to[n][0] - x) * i) / steps, y + ((to[n][1] - y) * i) / steps]));
        await page.waitForTimeout(wait);
      }
      if (!hold) await send("touchEnd", []);
    },
    up: () => send("touchEnd", []),
    async tap(x, y) {
      await send("touchStart", [[x, y]]);
      await send("touchEnd", []);
    },
  };
};
const rest = (page) => page.waitForTimeout(900);

test("it grows out of its square, and goes back into it", async () => {
  const page = await start();
  const tile = tiles(page).nth(4);
  const id = await tile.getAttribute("data-photo");
  const box = await tile.boundingBox();
  const watch = page.evaluate(async () => {
    const out = [];
    while (!document.querySelector("[data-stage]")) await new Promise(requestAnimationFrame);
    for (const t0 = performance.now(); performance.now() - t0 < 900; ) {
      const inner = document.querySelector("[data-stage]")?.firstElementChild.querySelector(":scope > :not([aria-hidden]) > div");
      if (inner) out.push([inner.getBoundingClientRect().width, inner.style.clipPath]);
      await new Promise(requestAnimationFrame);
    }
    return out;
  });
  await tile.click();
  const grown = await watch;
  assert.ok(grown[0][0] < box.width * 2.4, `it starts small: ${grown[0]}`);
  assert.match(grown[0][1], /inset/);
  assert.ok(grown.some(([w]) => w > box.width * 1.5 && w < wide * 0.95));
  assert.deepEqual(grown.at(-1), [wide, ""]);
  assert.equal(openId(page), id);
  assert.equal(await page.evaluate((i) => getComputedStyle(document.querySelector(`[data-photo="${i}"]`)).opacity, id), "0", "it is not in two places");
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Back to the list" }).click();
  await page.waitForTimeout(200);
  const back = await seen(page).catch(() => null);
  if (back) assert.ok(back.w < wide);
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.waitForFunction((i) => document.activeElement?.getAttribute("data-photo") === i, id);
  assert.equal(await page.evaluate((i) => getComputedStyle(document.querySelector(`[data-photo="${i}"]`)).opacity, id), "1");
  assert.deepEqual(page.problems, []);
});

test("it turns with the finger; a little is not meant, and at the ends it gives and stays", async () => {
  const page = await start();
  const ids = await tiles(page).evaluateAll((all) => all.slice(0, 4).map((t) => t.dataset.photo));
  await tiles(page).nth(1).click();
  await rest(page);
  const f = await fingers(page);
  await f.drag([[300, 400]], [[180, 404]], { hold: true });
  assert.ok(Math.abs((await seen(page)).slid + 120) < 14, "it is where the finger is");
  await page.waitForTimeout(150);
  await f.up();
  await rest(page);
  assert.equal(openId(page), ids[1]);
  assert.equal((await seen(page)).slid, 0);
  await f.drag([[320, 400]], [[60, 404]]);
  await page.waitForFunction((id) => location.search.includes(id), ids[2]);
  await rest(page);
  assert.equal((await seen(page)).slid, 0);
  for (const id of [ids[1], ids[0]]) {
    await f.drag([[80, 400]], [[340, 404]]);
    await page.waitForFunction((i) => location.search.includes(i), id);
    await rest(page);
  }
  await f.drag([[80, 400]], [[340, 404]]);
  await rest(page);
  assert.equal(openId(page), ids[0]);
  // The strip goes straight to one.
  await page.locator("[data-strip] button:not([disabled])").nth(3).click();
  await page.waitForFunction((id) => location.search.includes(id), ids[3]);
  assert.deepEqual(page.problems, []);
});

test("pulled down it follows, and is put away or comes back", async () => {
  const page = await start();
  const tile = tiles(page).nth(4);
  const id = await tile.getAttribute("data-photo");
  await tile.click();
  await rest(page);
  const f = await fingers(page);
  await f.drag([[200, 300]], [[205, 370]], { hold: true, wait: 20 });
  const mid = await seen(page);
  assert.ok(mid.k < 0.99 && mid.k > 0.7);
  await page.waitForTimeout(150);
  await f.up();
  await rest(page);
  assert.equal((await seen(page)).k, 1);
  assert.equal(openId(page), id);
  await f.drag([[200, 300]], [[230, 520]]);
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(openId(page), null);
  await page.waitForFunction((i) => document.activeElement?.getAttribute("data-photo") === i, id);
  // Up: what is known of it.
  await tile.click();
  await rest(page);
  await f.drag([[200, 500]], [[204, 380]]);
  await page.getByRole("complementary", { name: "Details" }).waitFor();
  assert.deepEqual(page.problems, []);
});

test("two fingers and a double tap bring it closer; there it is moved, and does not turn", async () => {
  const page = await start();
  await tiles(page).nth(4).click();
  await rest(page);
  const id = openId(page);
  const f = await fingers(page);
  await f.drag([[170, 400], [230, 400]], [[80, 400], [320, 400]]);
  await rest(page);
  const close = await seen(page);
  assert.ok(close.k > 2.5 && close.k < 6, String(close.k));
  await f.drag([[300, 420]], [[200, 420]], { wait: 20 });
  await rest(page);
  const moved = await seen(page);
  assert.ok(moved.x < close.x - 60);
  assert.equal(openId(page), id);
  await f.tap(200, 400);
  await f.tap(202, 401);
  await rest(page);
  assert.equal((await seen(page)).k, 1);
  await f.tap(200, 400);
  await f.tap(202, 401);
  await rest(page);
  assert.ok((await seen(page)).k >= 2.4);
  await f.tap(200, 400);
  await f.tap(202, 401);
  await rest(page);
  // One tap puts the bars away, and brings them back.
  await f.tap(200, 400);
  await page.waitForFunction(() => document.querySelector("[role=dialog] header").inert);
  await rest(page);
  await f.tap(200, 400);
  await page.waitForFunction(() => !document.querySelector("[role=dialog] header").inert);
  // Pinched together it is put away.
  await f.drag([[60, 400], [340, 400]], [[180, 400], [220, 400]]);
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => visualViewport.scale), 1);
  assert.deepEqual(page.problems, []);
});

test("with the keyboard, the wheel and the button, also with reduced motion", async () => {
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const page = await start({ viewport: { width: 1280, height: 860 }, reducedMotion });
    const ids = await tiles(page).evaluateAll((all) => all.slice(0, 4).map((t) => t.dataset.photo));
    await tiles(page).nth(1).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").waitFor();
    await rest(page);
    await page.keyboard.press("+");
    await rest(page);
    const k = (await seen(page)).k;
    assert.ok(k > 1.3, String(k));
    const x = (await seen(page)).x;
    await page.keyboard.press("+");
    await page.keyboard.press("+");
    await rest(page);
    await page.keyboard.press("ArrowRight");
    await rest(page);
    assert.ok((await seen(page)).x < x);
    assert.equal(openId(page), ids[1], "closer, the arrows move it");
    await page.getByRole("button", { name: "Fit to the window" }).click();
    await rest(page);
    assert.equal((await seen(page)).k, 1);
    await page.mouse.move(400, 400);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await rest(page);
    assert.ok((await seen(page)).k > 1.3);
    await page.getByRole("button", { name: "Fit to the window" }).click();
    await rest(page);
    await page.locator("[data-stage]").focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction((id) => location.search.includes(id), ids[2]);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.waitForFunction((id) => document.activeElement?.getAttribute("data-photo") === id, ids[2]);
    assert.deepEqual(page.problems, []);
  }
});

test("Share opens the device's own drawer with the photos; where there is none it makes a link", async () => {
  const withDrawer = async (how) => {
    const page = await open(browser, how);
    await page.addInitScript(() => {
      window.given = [];
      window.answer = null;
      navigator.canShare = ({ files }) => files.every((f) => /jpeg|png|webp|mp4/.test(f.type));
      navigator.share = async ({ files }) => {
        window.given.push(files.map((f) => [f.name, f.type, f.size]));
        if (window.answer) throw new DOMException("no", window.answer);
      };
    });
    await page.goto(`${AT}/photos`);
    await tiles(page).first().waitFor();
    await settle(page);
    return page;
  };
  const page = await withDrawer({ viewport: PHONE });
  await tiles(page).nth(2).click();
  await page.getByRole("dialog").first().getByRole("button", { name: "Share", exact: true }).click();
  await page.waitForFunction(() => window.given.length === 1);
  const [[name, type, size]] = (await page.evaluate(() => window.given))[0];
  assert.match(name, /\.\w+$/);
  assert.match(type, /^image\//);
  assert.ok(size > 100);
  await page.getByRole("dialog", { name: /^Share/ }).waitFor({ state: "detached" });
  await page.goBack();

  // Put away without choosing anybody: they stay chosen. Refused for want of a press: the button is one.
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  await tiles(page).nth(0).click();
  await tiles(page).nth(1).click();
  const bar = page.getByRole("region", { name: "Chosen photos" });
  await page.evaluate(() => (window.answer = "NotAllowedError"));
  await bar.getByRole("button", { name: "Share", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Share 2 photos" });
  await page.waitForFunction(() => window.given.length === 2);
  await ask.getByRole("button", { name: "Share", exact: true }).waitFor();
  assert.deepEqual(await faults(page), []);
  await page.evaluate(() => (window.answer = "AbortError"));
  await ask.getByRole("button", { name: "Share", exact: true }).click();
  await ask.waitFor({ state: "detached" });
  await bar.getByRole("button", { name: "Share", exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.given)).at(-1).length, 2);
  await page.evaluate(() => (window.answer = "NotAllowedError"));
  await bar.getByRole("button", { name: "Share", exact: true }).click();
  await ask.getByRole("button", { name: "Make a PixelRoll link" }).click();
  await page.getByRole("dialog").getByText(/link/i).first().waitFor();
  await page.keyboard.press("Escape");
  // More than it takes at once.
  await tiles(page).nth(11).click({ modifiers: ["Shift"] });
  await bar.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByText(/10 photos at a time/).waitFor();
  assert.deepEqual(page.problems, []);

  const none = await start({ reducedMotion: "reduce", viewport: { width: 1280, height: 860 } });
  await tiles(none).nth(2).click();
  assert.equal(await none.getByRole("button", { name: "Share", exact: true }).count(), 0);
  await none.getByRole("button", { name: "Share with a link" }).waitFor();
});
