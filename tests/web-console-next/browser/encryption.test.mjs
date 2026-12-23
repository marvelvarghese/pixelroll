// An encrypted library, end to end in a browser (PXC-13).
//   SCENE=demo PHOTOS=6, freshly started
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { API, AT, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const O = `${API}/v1/organizations/org_588df0a755204f96a6bf0da326e9daa0`;
const headers = { authorization: "Bearer usr_owner", "content-type": "application/json" };
const call = async (method, path, body) => (await (await fetch(O + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })).json()).data;
const raw = async (path) => Buffer.from(await (await fetch(O + path, { headers })).arrayBuffer());
const PASSPHRASE = "orbit velvet cactus lantern";
const NAME = "Passport of Asha.png";

let browser;
let recovery;
let library;
let picture;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

/** Everything a window sends, to look through for what must never leave it. */
function listen(page) {
  const sent = [];
  page.on("request", (r) => sent.push(r.url() + JSON.stringify(r.headers()) + (r.postDataBuffer()?.toString("latin1") ?? "")));
  return sent;
}
const leaks = (sent) => {
  const plain = recovery.replaceAll("-", "");
  return sent.filter((s) => s.includes(PASSPHRASE) || s.includes(encodeURIComponent(PASSPHRASE)) || s.includes(recovery) || s.includes(plain) || s.includes(recovery.slice(0, 11)) || s.includes(NAME) || s.includes(encodeURIComponent(NAME)));
};
const kept = (page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));

test("nobody gets an encrypted library before they typed the recovery key back and said that they know", async () => {
  const page = await open(browser);
  const sent = listen(page);
  await page.goto(`${AT}/libraries`);
  await page.getByRole("link", { name: "New library" }).click();
  await page.getByLabel("Name").fill("Papers");
  await page.getByRole("radio", { name: /Only you/ }).click();
  await page.getByLabel("Passphrase", { exact: true }).fill("short");
  await page.getByLabel("The same again").fill("shorter");
  await page.getByRole("button", { name: "Go on to the recovery key" }).click();
  await page.getByText("Use at least 12 characters.").waitFor();
  await page.getByText("The two are not the same.").waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByLabel("The same again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Go on to the recovery key" }).click();
  recovery = (await page.getByTestId("recovery-key").innerText()).trim();
  assert.match(recovery, /^[0-9A-Z-]{60,}$/);
  await page.getByText(/your photos are gone/).waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "I have saved it" }).click();
  assert.equal((await page.locator("main").innerText()).includes(recovery.slice(0, 11)), false, "typed from what was saved, not from the page");
  const make = page.getByRole("button", { name: "Make the library" });
  // One letter in the middle: of the last one only a bit counts.
  await page.getByLabel("Type it from what you saved").fill(recovery.replace(/^(.{20})(.)/, (_, start, c) => start + (c === "7" ? "8" : "7")));
  assert.equal(await make.isDisabled(), true, "not without a yes");
  await page.getByRole("checkbox").click();
  await make.click();
  await page.getByText(/That is not a recovery key/).waitFor();
  assert.equal((await call("GET", "/photos/tenants/current")).libraries.length, 1, "none was made yet");
  await page.getByLabel("Type it from what you saved").fill(recovery.toLowerCase().replaceAll("-", " "));
  await make.click();
  await page.getByRole("heading", { level: 1, name: "Papers" }).waitFor();
  await page.getByText("Open in this tab", { exact: true }).waitFor();
  library = (await call("GET", "/photos/tenants/current")).libraries.find((l) => l.name === "Papers");
  assert.match(library.encryption.keyId, /^[0-9a-f]{16}$/);
  assert.deepEqual(leaks(sent), []);
  await settle(page);
  assert.deepEqual(await faults(page), []);

  // A photo goes in encrypted, and is seen here all the same.
  await page.getByRole("link", { name: "See its photos" }).click();
  await page.getByText("No photos yet").waitFor();
  picture = Buffer.from(await page.evaluate(async () => {
    const c = new OffscreenCanvas(600, 400);
    const g = c.getContext("2d");
    g.fillStyle = "#285";
    g.fillRect(0, 0, 600, 400);
    g.fillStyle = "#fd4";
    g.fillRect(200, 100, 200, 200);
    return Array.from(new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer()));
  }));
  await page.getByTestId("upload-input").setInputFiles({ name: NAME, mimeType: "image/png", buffer: picture });
  await page.getByText("1 photo uploaded").waitFor();
  await page.locator("[data-photo^=ast_] img").first().waitFor();
  const [asset] = await call("POST", "/photos/search", { libraryId: library.id });
  assert.equal(asset.originalName, null);
  assert.equal(asset.encrypted.plainBytes, picture.length);
  for (const part of ["original", "thumbnail", "preview"]) {
    const there = await raw(`/photos/assets/${asset.id}/${part}`);
    assert.equal(there.subarray(0, 8).toString(), "PXENC001", part);
    assert.equal(there.includes(picture.subarray(0, 32)), false);
  }
  assert.deepEqual(leaks(sent), []);
  await page.locator("[data-photo^=ast_]").first().click();
  await page.getByRole("button", { name: "Show details" }).click();
  await page.getByRole("complementary", { name: "Details" }).getByRole("heading", { name: NAME }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Share with a link" }).count(), 0, "whoever opens a link has no key");
  await page.getByRole("button", { name: "More", exact: true }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download" }).click()]);
  assert.equal(file.suggestedFilename(), NAME);
  assert.deepEqual(readFileSync(await file.path()), picture);
  const there = await kept(page);
  assert.equal([PASSPHRASE, recovery, NAME].some((x) => there.includes(x)), false);
  assert.ok(there.includes(library.encryption.keyId), "the browser knows it as encrypted from now on");
  assert.deepEqual(page.problems, []);
});

test("another tab sees locks until the passphrase is right; the recovery key opens it too, and gives a new passphrase", async () => {
  const page = await open(browser, { viewport: PHONE, theme: "dark" });
  const sent = listen(page);
  await page.goto(`${AT}/photos?library=${library.id}`);
  await page.getByText(/Papers is encrypted/).waitFor();
  const photo = page.locator("[data-photo^=ast_]").first();
  await photo.waitFor();
  await settle(page);
  assert.equal(await photo.locator("img").count(), 0);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Open it" }).click();
  await page.getByLabel("Passphrase").fill("not the passphrase");
  await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText("That does not open this library.").waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Use the recovery key" }).click();
  await page.getByLabel("Recovery key").fill(recovery);
  await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("dialog", { name: "Choose a new passphrase?" }).waitFor();
  await page.getByLabel("Passphrase", { exact: true }).fill(`${PASSPHRASE} two`);
  await page.getByLabel("The same again").fill(`${PASSPHRASE} two`);
  // A browser that cannot do it says so, and the dialog can still be used.
  await page.evaluate(() => {
    const real = crypto.subtle.deriveKey;
    crypto.subtle.deriveKey = function (...a) {
      crypto.subtle.deriveKey = real;
      return Promise.reject(new DOMException("no", "OperationError"), a);
    };
  });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText(/could not make the new passphrase\. The old one still works/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Not now" }).isEnabled(), true);
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("The new passphrase is set").first().waitFor();
  await photo.locator("img").waitFor();
  assert.deepEqual(leaks(sent), []);

  // Locked again: what was shown is gone, and files chosen now wait for the key.
  await page.goto(`${AT}/libraries/${library.id}`);
  await page.getByText("Locked in this tab").waitFor();
  await page.goto(`${AT}/photos?library=${library.id}`);
  await page.getByTestId("upload-input").setInputFiles({ name: "Second.png", mimeType: "image/png", buffer: Buffer.concat([picture, Buffer.from("2")]) });
  await page.getByRole("dialog", { name: "Open Papers" }).waitFor();
  await page.getByLabel("Passphrase").fill(PASSPHRASE);
  await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText("That does not open this library.").waitFor();
  await page.getByLabel("Passphrase").fill(`${PASSPHRASE} two`);
  await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText("1 photo uploaded").waitFor();
  assert.equal((await call("POST", "/photos/search", { libraryId: library.id })).every((a) => a.encrypted), true);
  assert.deepEqual(page.problems, []);
});

test("a server that says the library is not encrypted is not believed, nor one that names another key", async () => {
  const context = await browser.newContext();
  const page = await open(browser, { context });
  await page.goto(`${AT}/photos?library=${library.id}`);
  await page.getByText(/Papers is encrypted/).waitFor();
  let say = null;
  const lie = async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    return r.fulfill({ response: res, json: { ...j, data: { ...j.data, libraries: j.data.libraries.map((l) => (l.id === library.id ? { ...l, encryption: say } : l)) } } });
  };
  await page.route("**/photos/tenants**", lie);
  const posts = [];
  page.on("request", (r) => r.method() === "POST" && /\/assets$/.test(r.url()) && posts.push(r.url()));
  await page.reload();
  await page.getByText("Papers was encrypted, and the server says it is not").waitFor();
  await page.getByTestId("upload-input").setInputFiles({ name: "Secret.png", mimeType: "image/png", buffer: picture });
  await page.getByText("Nothing was uploaded").first().waitFor();
  await settle(page);
  assert.deepEqual(posts, []);
  assert.deepEqual(await faults(page), []);

  say = { keyId: "0123456789abcdef" };
  await page.reload();
  await page.getByText(/gave out another key/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Open it" }).count(), 0, "no passphrase is asked for");
  await context.close();
});

test("locking a library takes its pictures off the page", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/libraries/${library.id}`);
  await page.getByRole("button", { name: "Open it" }).click();
  await page.getByLabel("Passphrase").fill(`${PASSPHRASE} two`);
  await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText("Open in this tab", { exact: true }).waitFor();
  await page.getByRole("link", { name: "See its photos" }).click();
  await page.locator("[data-photo^=ast_] img").first().waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Lock it" }).click();
  await page.getByText("Locked in this tab").waitFor();
  await page.getByRole("link", { name: "See its photos" }).click();
  await page.getByText(/Papers is encrypted/).waitFor();
  await page.locator("[data-photo^=ast_]").first().waitFor();
  await settle(page);
  assert.equal(await page.locator("[data-photo^=ast_] img").count(), 0);
  assert.deepEqual(page.problems, []);
});

/** Drops a file on the page, as a hand does. */
const drop = (page, name) =>
  page.evaluate(([bytes, name]) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], name, { type: "image/png" }));
    for (const type of ["dragenter", "dragover", "drop"]) window.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, [[...picture, ...Buffer.from(name)], name]);
const posted = (page) => {
  const posts = [];
  page.on("request", (r) => r.method() === "POST" && /\/assets$/.test(r.url()) && posts.push(r.url().split("/").at(-2)));
  return posts;
};
const names = async (libraryId) => (await call("POST", "/photos/search", { libraryId })).map((a) => a.originalName);

test("photos dropped on an encrypted library never go to another one", async () => {
  await call("PUT", `/photos/libraries/${library.id}/members/usr_viewer`, { role: "viewer" });
  const page = await open(browser, { who: "usr_viewer" });
  const posts = posted(page);
  await page.goto(`${AT}/photos?library=${library.id}`);
  await page.getByText(/Papers is encrypted/).waitFor();
  await settle(page);
  assert.equal(await page.getByRole("button", { name: "Upload" }).count(), 0);
  assert.equal(await page.getByTestId("upload-input").count(), 0);
  await drop(page, "Dropped.png");
  await settle(page);
  assert.deepEqual(posts, []);
  assert.deepEqual(page.problems, []);
});

test("where some libraries are encrypted and some are not, the person says which", async () => {
  const plain = (await call("GET", "/photos/tenants/current")).libraries.find((l) => l.role === "owner" && !l.encryption);
  const page = await open(browser);
  const posts = posted(page);
  await page.goto(`${AT}/photos`);
  await page.getByText(/Papers is encrypted/).waitFor();
  await drop(page, "Which.png");
  const ask = page.getByRole("dialog", { name: "Which library?" });
  await ask.waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  assert.equal(await ask.getByRole("button", { name: "Upload" }).isDisabled(), true, "none is chosen for them");
  assert.deepEqual(posts, []);
  await ask.getByRole("radio", { name: new RegExp(`^${plain.name}`) }).click();
  await ask.getByRole("button", { name: "Upload" }).click();
  await page.getByText("1 photo uploaded").waitFor();
  assert.deepEqual(posts, [plain.id]);
  assert.ok((await names(plain.id)).includes("Which.png"));
  assert.deepEqual(page.problems, []);
});

test("an encrypted library that the server shows as another, or fills with photos of its own, is noticed", async () => {
  const page = await open(browser);
  const posts = posted(page);
  await page.goto(`${AT}/photos?library=${library.id}`);
  await page.getByText(/Papers is encrypted/).waitFor();
  // Its photos come as if they were not encrypted.
  const bare = (v) => (Array.isArray(v) ? v.map(bare) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "encrypted").map(([k, x]) => [k, bare(x)])) : v);
  const strip = async (r) => {
    const res = await r.fetch();
    return /json/.test(res.headers()["content-type"] ?? "") ? r.fulfill({ response: res, json: bare(await res.json()) }) : r.fulfill({ response: res });
  };
  await page.route(/\/photos\/(timeline|assets\/ast_[^/]+$)/, strip);
  await page.reload();
  const photo = page.getByRole("button", { name: /, not encrypted$/ }).first();
  await photo.waitFor();
  await photo.click();
  await page.getByText("Not encrypted, though its library is").waitFor();
  await page.keyboard.press("Escape");
  await page.unrouteAll({ behavior: "wait" });

  // The same library by another id, and not encrypted.
  const id = `lib_${"0".repeat(26)}`;
  await page.route("**/photos/tenants**", async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    return r.fulfill({ response: res, json: { ...j, data: { ...j.data, libraries: j.data.libraries.map((l) => (l.id === library.id ? { ...l, id, encryption: null } : l)) } } });
  });
  await page.goto(`${AT}/photos?library=${id}`);
  await page.getByRole("button", { name: "Upload" }).waitFor();
  await page.getByTestId("upload-input").setInputFiles({ name: "Secret.png", mimeType: "image/png", buffer: picture });
  const ask = page.getByRole("dialog", { name: "Papers is not encrypted" });
  await ask.getByText(/stop here/).waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await ask.getByRole("button", { name: "Cancel" }).click();
  await settle(page);
  assert.deepEqual(posts, []);

  // One the person said yes to does not stand for another under its name.
  await page.evaluate((i) => localStorage.setItem(`pixelroll.plain.${i}`, "Asha’s photos"), id);
  await page.reload();
  await page.getByTestId("upload-input").setInputFiles({ name: "Secret.png", mimeType: "image/png", buffer: picture });
  await ask.waitFor();
  assert.deepEqual(posts, []);
  assert.deepEqual(page.problems, []);
});

test("signing out in one tab closes the library in the others", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/libraries/${library.id}`);
  await page.getByRole("button", { name: "Open it" }).click();
  await page.getByLabel("Passphrase").fill(`${PASSPHRASE} two`);
  await page.getByRole("dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText("Open in this tab", { exact: true }).waitFor();
  const other = await page.context().newPage();
  await other.goto(`${AT}/libraries`);
  await other.evaluate(() => localStorage.removeItem("pixelroll.next.token"));
  await page.waitForURL(/\/login/);
  assert.equal(await page.getByText("Open in this tab", { exact: true }).count(), 0);
});

test("a library whose answer was lost is found again, and not made twice", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/libraries/new`);
  await page.getByLabel("Name").fill("Lost");
  await page.getByRole("radio", { name: /Only you/ }).click();
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByLabel("The same again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Go on to the recovery key" }).click();
  const key = (await page.getByTestId("recovery-key").innerText()).trim();
  await page.getByRole("button", { name: "I have saved it" }).click();
  await page.getByLabel("Type it from what you saved").fill(key);
  await page.getByRole("checkbox").click();
  // It is made, but neither that nor the list comes back.
  let made = 0;
  await page.route(/\/photos\/(libraries|tenants\/current)$/, async (r) => {
    if (r.request().method() === "POST") {
      made++;
      await r.fetch();
    }
    await r.abort();
  });
  await page.getByRole("button", { name: "Make the library" }).click();
  await page.getByText(/it is not known whether the library was made/).waitFor();
  await page.unrouteAll({ behavior: "wait" });
  page.on("request", (r) => r.method() === "POST" && /\/photos\/libraries$/.test(r.url()) && made++);
  await page.getByRole("button", { name: "Make the library" }).click();
  await page.getByRole("heading", { level: 1, name: "Lost" }).waitFor();
  await page.getByText("Open in this tab", { exact: true }).waitFor();
  assert.equal(made, 1);
  assert.equal((await call("GET", "/photos/tenants/current")).libraries.filter((l) => l.name === "Lost").length, 1);
});

test("pictures are gone from the page's memory once its person has left the photos or signed out", async () => {
  const leave = (page) => page.evaluate(() => window.next.router.push("/join"));
  const signOut = async (page) => {
    // From the photos themselves, not by way of another page.
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("log");
    await page.getByRole("option", { name: "Logout" }).click();
  };
  for (const [go, to] of [[leave, /\/join/], [signOut, /\/login/]]) {
    const page = await open(browser);
    // Signing out loads the page again, which alone would hide what is asked here: so it is noted when each goes.
    await page.context().addInitScript(() => {
      const real = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = (u) => {
        sessionStorage.setItem("revoked", `${sessionStorage.getItem("revoked") ?? ""} ${u}`);
        real(u);
      };
    });
    await page.goto(`${AT}/photos`);
    const picture = page.locator("[data-photo^=ast_] img").first();
    await picture.waitFor();
    const url = await picture.getAttribute("src");
    const revoked = () => page.evaluate(() => sessionStorage.getItem("revoked") ?? "");
    assert.match(url, /^blob:/);
    assert.equal((await revoked()).includes(url), false);
    await go(page);
    await page.waitForURL(to);
    assert.ok((await revoked()).includes(url), String(to));
    await page.context().close();
  }
});
