// A photo is edited here in the browser, and its original can be had back
// (PXE-8). What comes out is held against the format's own sums.
//   SCENE=demo PHOTOS=12, freshly started
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { API, AT, CONSOLE, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const here = createRequire(import.meta.url);
const esbuild = createRequire(here.resolve("../../../packages/cli/package.json"))("esbuild");
const viaWrangler = createRequire(createRequire(here.resolve("../../../apps/web-console-next/package.json")).resolve("wrangler/package.json"));
const sharp = createRequire(viaWrangler.resolve("miniflare"))("sharp");
const { outputFiles } = await esbuild.build({ entryPoints: [new URL("../../../packages/contracts/src/photo-edits.ts", import.meta.url).pathname], bundle: true, write: false, format: "esm" });
const format = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

let browser;
before(async () => (browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })));
after(() => browser.close());

const api = async (page, path, init = {}) => {
  const token = await page.evaluate(() => localStorage.getItem("pixelroll.next.token"));
  return fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
};
const at = {};
const start = async (n, how) => {
  const page = await open(browser, how);
  // Where the page itself reads its photos from.
  page.on("request", (r) => { const m = /\/v1\/organizations\/([^/]+)\/photos\//.exec(r.url()); if (m) at.org = m[1]; });
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo^=ast_]").first().waitFor();
  await settle(page);
  const tile = page.locator("[data-photo^=ast_]").nth(n);
  const id = await tile.getAttribute("data-photo");
  await tile.click();
  await page.getByRole("button", { name: "Show details" }).waitFor();
  return { page, id, asset: (path) => `/v1/organizations/${at.org}/photos/assets/${id}${path}` };
};
const edit = async (page) => {
  if (await page.getByRole("button", { name: "Edit", exact: true }).isVisible()) await page.getByRole("button", { name: "Edit", exact: true }).click();
  else {
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  }
  await page.locator("[data-editor-stage] canvas").waitFor();
  await page.waitForTimeout(400);
};
const slide = (page, name, to) => page.getByRole("slider", { name }).fill(String(to));
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const done = async (page, says = "Saved") => {
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText(says, { exact: true }).first().waitFor();
  await page.locator("[data-editor-stage]").waitFor({ state: "detached" });
};
const points = async (bytes) => {
  // As the numbers are in the file, whatever colours it says they are.
  const { data, info } = await sharp(Buffer.from(bytes)).keepIccProfile().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, at: (x, y) => { const p = (Math.min(info.height - 1, Math.floor(y)) * info.width + Math.min(info.width - 1, Math.floor(x))) * 3; return [data[p] / 255, data[p + 1] / 255, data[p + 2] / 255]; } };
};
/** How far what was made is from what the format says, in shares of the whole range: on the average, and all but the worst 2 in 100. */
const compared = async (page, asset, e) => {
  const [from, made] = await Promise.all(["/original", "/full"].map(async (p) => points(await (await api(page, asset(p))).arrayBuffer())));
  const size = { width: from.w, height: from.h };
  assert.deepEqual({ width: made.w, height: made.h }, format.croppedSize(size, e.crop));
  const off = [];
  for (let i = 0; i < 40; i++) for (let k = 0; k < 40; k++) {
    const [u, v] = [(i + 0.5) / 40, (k + 0.5) / 40];
    const [x, y] = [Math.floor(u * made.w), Math.floor(v * made.h)];
    const p = format.sourceOf(size, e.crop, (x + 0.5) / made.w, (y + 0.5) / made.h);
    const dark = format.vignetteAt({ width: made.w, height: made.h }, e.adjust.vignette ?? 0, (x + 0.5) / made.w, (y + 0.5) / made.h);
    const want = format.editedColour(from.at(p.x * from.w, p.y * from.h), e).map((c) => c * dark);
    const got = made.at(x, y);
    off.push(Math.max(...want.map((c, n) => Math.abs(c - got[n]))));
  }
  off.sort((a, b) => a - b);
  return { mean: off.reduce((a, b) => a + b, 0) / off.length, most: off[Math.floor(off.length * 0.98)] };
};

test("light, a look and a crop come out as the format says, and the original comes back", async () => {
  const { page, id, asset } = await start(0);
  await edit(page);
  assert.deepEqual(await faults(page), []);
  await shot(page, "editor-adjust");
  assert.ok(await page.getByRole("button", { name: "Done" }).isDisabled(), "nothing was done yet");
  await slide(page, "Contrast", 40);
  await slide(page, "Saturation", -30);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await slide(page, "Warmth", 25);
  await slide(page, "Vignette", 60);
  await page.getByRole("button", { name: "Looks" }).click();
  await page.getByRole("button", { name: "Petrol" }).click();
  await slide(page, "Strength", 50);
  assert.deepEqual(await faults(page), []);
  await shot(page, "editor-looks");
  await page.getByRole("button", { name: "Crop" }).click();
  await page.getByRole("button", { name: "Rotate" }).click();
  await page.getByRole("button", { name: "Square" }).click();
  await page.waitForTimeout(500);
  assert.deepEqual(await faults(page), []);
  await shot(page, "editor-crop");
  await done(page);
  const { data } = await (await api(page, asset("/edit"))).json();
  assert.equal(data.revision, 1);
  assert.deepEqual(data.edit.adjust, { contrast: 40, saturation: -30, warmth: 25, vignette: 60 });
  assert.deepEqual(data.edit.look, { name: "petrol", strength: 50 });
  assert.equal(data.edit.crop.quarters, 1);
  const e = format.readPhotoEdit(data.edit, { width: 1200, height: 800 });
  const off = await compared(page, asset, e);
  assert.ok(off.mean < 0.012 && off.most < 0.05, JSON.stringify(off));
  // The page shows the new picture, and says so.
  await page.getByRole("button", { name: "Show details" }).click();
  await page.getByText(/^Edited \d/).waitFor();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download the original" }).click()]);
  assert.match(file.suggestedFilename(), /\.jpg$/);
  // Opened again it goes on from there, and one press undoes all of it.
  await edit(page);
  assert.equal(await page.getByRole("slider", { name: "Contrast" }).inputValue(), "40");
  await page.getByRole("button", { name: "Undo all" }).click();
  await page.getByText("The original is back").first().waitFor();
  assert.equal((await (await api(page, asset("/edit"))).json()).data, null);
  await page.getByText(/^Edited \d/).waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get("photo")), id);
  assert.deepEqual(page.problems, []);
});

test("on a phone: Auto, one slider at a time, and a corner that a finger draws", async () => {
  const { page, asset } = await start(1, { viewport: PHONE });
  await edit(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Auto" }).click();
  await page.getByRole("button", { name: "Shadows" }).click();
  await slide(page, "Shadows", 33);
  await shot(page, "editor-phone");
  await page.getByRole("button", { name: "Crop" }).click();
  await page.getByRole("button", { name: "Free" }).click();
  await page.waitForTimeout(500);
  const box = await page.locator("[data-part]").boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  await touch("touchStart", box.x + 3, box.y + 3);
  for (let i = 1; i <= 8; i++) await touch("touchMove", box.x + 3 + (box.width * 0.25 * i) / 8, box.y + 3 + (box.height * 0.2 * i) / 8);
  await touch("touchEnd");
  await page.waitForTimeout(300);
  const now = await page.locator("[data-part]").boundingBox();
  assert.ok(Math.abs(now.x - box.x - box.width * 0.25) < 3 && Math.abs(now.y - box.y - box.height * 0.2) < 3, JSON.stringify([box, now]));
  assert.ok(Math.abs(now.x + now.width - box.x - box.width) < 1.5, "the corner across stays");
  // The same with keys.
  await page.getByRole("button", { name: "Lower right corner" }).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await faults(page), []);
  await slide(page, "Straighten", 6);
  await shot(page, "editor-phone-crop");
  await done(page);
  const { data } = await (await api(page, asset("/edit"))).json();
  assert.equal(data.edit.crop.degrees, 6);
  assert.equal(data.edit.adjust.shadows, 33);
  const off = await compared(page, asset, format.readPhotoEdit(data.edit, { width: 1200, height: 800 }));
  assert.ok(off.mean < 0.015 && off.most < 0.07, JSON.stringify(off));
  assert.deepEqual(page.problems, []);
});

test("leaving asks when something would be lost, and an edit made elsewhere meanwhile is not written over", async () => {
  const { page, asset } = await start(2);
  await edit(page);
  await page.keyboard.press("Escape");
  await page.locator("[data-editor-stage]").waitFor({ state: "detached" });
  await edit(page);
  await slide(page, "Brightness", 20);
  await page.keyboard.press("Escape");
  await page.getByText("Leave without saving?").waitFor();
  await page.getByRole("button", { name: "Stay" }).click();
  // A phone was faster.
  const other = { version: 1, adjust: { tint: 9 } };
  const r = await api(page, asset("/edit"), { method: "PUT", headers: { "content-type": "image/jpeg", "x-pixelroll-edit": Buffer.from(JSON.stringify(other)).toString("base64url"), "x-pixelroll-edit-revision": "0" }, body: await sharp({ create: { width: 90, height: 60, channels: 3, background: "teal" } }).jpeg().toBuffer() });
  assert.equal(r.status, 201);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByText(/edited somewhere else meanwhile/).waitFor();
  assert.deepEqual((await (await api(page, asset("/edit"))).json()).data.edit, other);
  await page.getByRole("button", { name: "Look at that edit" }).click();
  await page.getByRole("button", { name: "More", exact: true }).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("slider", { name: "Tint" }).inputValue(), "9");
  assert.deepEqual(page.problems, []);
});

test("a file that the browser cannot open is said so, and stays as it is", async () => {
  const page = await open(browser);
  await page.route(`${API}/**/original*`, (route) => route.fulfill({ status: 200, contentType: "image/heic", headers: { "access-control-allow-origin": CONSOLE }, body: Buffer.from("no picture") }));
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo^=ast_]").nth(3).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByText(/This browser cannot open this kind of photo/).waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Show details" }).waitFor();
  assert.deepEqual(page.problems, []);
});

test("a large photo with more colours than a page's keeps every point and its colours", async () => {
  const { page: first, asset } = await start(4);
  const { data } = await (await api(first, asset(""))).json();
  // Soft colours, so that what is compared is the edit and not how a JPEG keeps edges.
  const [w, h] = [5000, 3750];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e02010"/><stop offset=".5" stop-color="#20c040"/><stop offset="1" stop-color="#1030d0"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#a)"/></svg>`;
  const file = await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).withIccProfile("p3").toBuffer();
  const sent = await api(first, `/v1/organizations/${at.org}/photos/libraries/${data.libraryId}/assets`, { method: "POST", headers: { "content-type": "image/jpeg", "x-pixelroll-filename": "Large.jpg", "x-pixelroll-taken-at": new Date().toISOString() }, body: file });
  assert.equal(sent.status, 201);
  const id = (await sent.json()).data.asset.id;
  await first.goto(`${AT}/photos?photo=${id}`);
  await first.getByRole("button", { name: "Show details" }).waitFor();
  const its = (path) => `/v1/organizations/${at.org}/photos/assets/${id}${path}`;
  await edit(first);
  await slide(first, "Contrast", 30);
  await first.getByRole("button", { name: "Crop" }).click();
  await slide(first, "Straighten", -12);
  const began = Date.now();
  await done(first);
  const took = Date.now() - began;
  const { data: saved } = await (await api(first, its("/edit"))).json();
  const made = Buffer.from(await (await api(first, its("/full"))).arrayBuffer());
  const about = await sharp(made).metadata();
  const e = format.readPhotoEdit(saved.edit, { width: w, height: h });
  assert.deepEqual({ width: about.width, height: about.height }, format.croppedSize({ width: w, height: h }, e.crop));
  assert.match(about.icc?.toString("latin1").replace(/\0/g, "") ?? "", /Display P3/, "it says which colours it has");
  const off = await compared(first, its, e);
  console.log(`${about.width} × ${about.height} in ${took} ms, off by ${JSON.stringify(off)}`);
  assert.ok(off.mean < 0.01 && off.most < 0.03, JSON.stringify(off));
  assert.deepEqual(first.problems, []);
});
