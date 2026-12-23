// Uploading from the browser, end to end (PXC-9).
//   SCENE=demo PHOTOS=6, freshly started
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { after, before, test } from "node:test";
import { API, AT, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const call = async (method, path, body) => (await (await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()).data;

/** A picture nobody has uploaded yet. */
function png(side = 12) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(side, 0); head.writeUInt32BE(side, 4); head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: side }, () => Buffer.concat([Buffer.from([0]), randomBytes(side * 3)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const files = (n, name = "New") => Array.from({ length: n }, (_, i) => ({ name: `${name} ${i + 1}.png`, mimeType: "image/png", buffer: png() }));

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

test("uploads go on while one looks elsewhere, and show up in the timeline by themselves", async () => {
  const page = await open(browser);
  await page.route("**/assets", async (r) => (r.request().method() === "POST" && (await new Promise((ok) => setTimeout(ok, 250))), r.continue()));
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo^=ast_]").first().waitFor();
  const before = (await call("GET", "/photos/statistics")).timeline.total;
  await page.getByTestId("upload-input").setInputFiles(files(12));
  const panel = page.getByRole("region", { name: "Uploads" });
  await panel.getByText(/^Uploading \d+ of 12$/).waitFor();
  await panel.getByRole("button", { name: "Show the files" }).click();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("main").getByRole("link", { name: "People" }).click();
  await page.getByRole("heading", { name: "People", level: 1 }).waitFor();
  await panel.getByText("12 photos uploaded").waitFor();
  assert.equal((await call("GET", "/photos/statistics")).timeline.total, before + 12);
  await panel.getByRole("button", { name: "Close" }).click();
  assert.equal(await panel.count(), 0);
  assert.deepEqual(page.problems, []);
});

test("files dropped on an album go into it", async () => {
  const album = await call("POST", "/photos/albums", { name: "Dropped" });
  const page = await open(browser);
  await page.goto(`${AT}/albums/${album.id}`);
  await page.getByText("Nothing in this album yet").waitFor();
  const [a, b] = files(2, "Drop");
  await page.evaluate(
    (all) => {
      const data = new DataTransfer();
      for (const f of all) data.items.add(new File([Uint8Array.from(atob(f.body), (c) => c.charCodeAt(0))], f.name, { type: "image/png" }));
      for (const type of ["dragenter", "dragover", "drop"]) window.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    },
    [a, b].map((f) => ({ name: f.name, body: f.buffer.toString("base64") })),
  );
  await page.locator("[data-photo^=ast_]").nth(1).waitFor();
  assert.equal((await call("GET", `/photos/albums/${album.id}`)).assetCount, 2);
  assert.deepEqual(page.problems, []);
});

test("what fails says why and is tried again; cancelling asks first", async () => {
  const page = await open(browser);
  let down = true;
  await page.route("**/assets", (r) => (r.request().method() === "POST" && down ? r.abort() : r.continue()));
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo^=ast_]").first().waitFor();
  await page.getByTestId("upload-input").setInputFiles(files(2, "Late"));
  const panel = page.getByRole("region", { name: "Uploads" });
  await panel.getByText("2 files could not be uploaded").waitFor();
  await panel.getByText(/PixelRoll could not be reached/).waitFor();
  down = false;
  await panel.getByRole("button", { name: "Try again" }).click();
  await panel.getByText("2 photos uploaded").waitFor();

  await page.unroute("**/assets");
  await page.route("**/assets", (r) => (r.request().method() === "POST" ? undefined : r.continue()));
  await page.getByTestId("upload-input").setInputFiles(files(3, "Never"));
  await panel.getByRole("button", { name: "Cancel uploads" }).click();
  await page.getByText("3 files would not be uploaded.").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel uploads" }).click();
  await panel.getByText("Upload cancelled").waitFor();
});

test("a file its storage does not take is refused with the limit, and what to do", async () => {
  const folder = mkdtempSync(join(tmpdir(), "pixelroll-refused-"));
  const film = join(folder, "Longer film.png");
  writeFileSync(film, Buffer.concat([png(), randomBytes(96 * 1024 * 1024)]));
  const page = await open(browser);
  // As plain WebDAV answers for a file over its limit; what the server itself says is tested in photos-worker.
  await page.route("**/photos/libraries/*/uploads", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 409, headers: { "access-control-allow-origin": "*" }, json: { error: { code: "large_upload_unsupported", message: "no", details: { maxBytes: 2 * 1024 ** 3 }, requestId: "r" } } }) : r.continue()));
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo^=ast_]").first().waitFor();
  await page.getByTestId("upload-input").setInputFiles(film);
  const panel = page.getByRole("region", { name: "Uploads" });
  await panel.getByText("Your storage takes files of up to 2 GB from PixelRoll. Add storage that takes larger ones, then try again.").first().waitFor({ timeout: 60_000 });
  await settle(page);
  assert.deepEqual(await faults(page), []);
  rmSync(folder, { recursive: true });
});

test("a large file goes in pieces; cut off by a closed tab, it goes on when it is chosen again", async () => {
  // Too large for one request. A picture with more after its end is still that picture.
  const film = join(mkdtempSync(join(tmpdir(), "pixelroll-large-")), "Long film.png");
  writeFileSync(film, Buffer.concat([png(), randomBytes(100 * 1024 * 1024)]));
  const size = statSync(film).size;
  const page = await open(browser);
  const sent = [];
  page.on("request", (r) => /\/content\?offset=/.test(r.url()) && sent.push(Number(new URL(r.url()).searchParams.get("offset"))));
  // The first piece arrives, and the next never does.
  await page.route(/\/content\?offset=[1-9]/, () => undefined);
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo^=ast_]").first().waitFor();
  await page.getByTestId("upload-input").setInputFiles(film);
  const panel = page.getByRole("region", { name: "Uploads" });
  await panel.getByRole("button", { name: "Show the files" }).click();
  await page.waitForRequest(/\/content\?offset=[1-9]/, { timeout: 60_000 });
  await panel.getByText(/^\d.* MB of 100 MB$/).first().waitFor();
  const [half] = await call("GET", "/photos/uploads");
  assert.ok(half.receivedBytes > 0 && half.receivedBytes < size);
  await page.close({ runBeforeUnload: false });

  const again = await open(browser);
  again.on("request", (r) => /\/content\?offset=/.test(r.url()) && sent.push(Number(new URL(r.url()).searchParams.get("offset"))));
  let lists = 0;
  again.on("request", (r) => r.method() === "GET" && /\/photos\/uploads$/.test(r.url()) && lists++);
  await again.goto(`${AT}/photos`);
  const left = again.getByRole("region", { name: "Unfinished uploads" });
  await left.getByRole("paragraph").filter({ hasText: "Long film.png" }).waitFor();
  await settle(again);
  assert.ok(lists <= 2, `asked ${lists} times`);
  assert.deepEqual(await faults(again), []);
  await Promise.all([again.waitForEvent("filechooser").then((c) => c.setFiles({ name: "Other.png", mimeType: "image/png", buffer: png() })), left.getByRole("button", { name: "Choose the file" }).click()]);
  await again.getByText("That is another file").first().waitFor();
  sent.length = 0;
  await Promise.all([again.waitForEvent("filechooser").then((c) => c.setFiles(film)), left.getByRole("button", { name: "Choose the file" }).click()]);
  const now = again.getByRole("region", { name: "Uploads" });
  await now.getByText("1 photo uploaded").waitFor({ timeout: 90_000 });
  assert.ok(sent.length > 0 && Math.min(...sent) >= half.receivedBytes, `goes on from ${half.receivedBytes}, not ${sent}`);
  assert.deepEqual(await call("GET", "/photos/uploads"), []);
  await left.waitFor({ state: "detached" });
  assert.deepEqual(again.problems, []);

  // Chosen once more, it is there already.
  await again.getByTestId("upload-input").setInputFiles(film);
  await now.getByText("Already in your library").waitFor({ timeout: 60_000 });
  rmSync(film);
});
