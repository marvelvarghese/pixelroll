// Immich servers: what the console shows of them against what an app then gets
// from them (PXK-4 to PXK-12). The app is played with its own requests.
//   SCENE=demo PHOTOS=6 ENCRYPTED_LIBRARIES=true, freshly started
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const O = `${API}/v1/organizations/org_588df0a755204f96a6bf0da326e9daa0`;
const say = async (method, path, body) => {
  const res = await fetch(O + path, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.ok(res.ok, `${method} ${path}: ${res.status} ${res.ok ? "" : await res.text()}`);
  return (await res.json()).data;
};

let browser;
let address;
let app;
before(async () => {
  browser = await chromium.launch();
  const encryption = { keyId: "0123456789abcdef", keyCheck: "0".repeat(32), kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: Buffer.alloc(16).toString("base64") }, wrappedKey: Buffer.alloc(60).toString("base64") };
  await say("POST", "/photos/libraries", { name: "Papers", encryption, recoveryKeySaved: true });
  await say("POST", "/photos/libraries", { name: "Holidays" });
});
after(() => browser.close());

/** What the Immich app asks of the server at `address`. */
const as = (token) => async (method, path, body) => {
  const res = await fetch(`${address}/api${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text && JSON.parse(text) };
};

test("a server is made as the form offers it, beside a library that is encrypted", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/immich`);
  await page.getByRole("button", { name: "Create server" }).click();
  const papers = page.getByRole("checkbox", { name: /Papers.*Encrypted, so the Immich app cannot show it/ });
  assert.deepEqual([await papers.isDisabled(), await papers.getAttribute("aria-checked")], [true, "false"]);
  await page.getByRole("radio", { name: "Only people I choose" }).click();
  await page.getByRole("checkbox", { name: /^You/ }).waitFor();
  await page.getByRole("checkbox", { name: /^Lin Wei/ }).waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("radio", { name: "Everyone in the workspace" }).click();
  await page.getByLabel("Name").fill("Family photos");
  await page.getByRole("button", { name: "Create server" }).click();
  await page.getByRole("heading", { level: 1, name: /Family photos/ }).waitFor();
  await page.getByText("After signing out, enter the whole address again.").waitFor();
  const larger = page.getByText("The app sends files of up to 95 MB. Upload larger videos in Photos.").getByRole("link", { name: "Photos" });
  assert.equal(await larger.getAttribute("href"), new URL(`${AT}/photos`).pathname);
  address = await page.getByText(/^http:\/\/localhost:\d+\/s\/family-photos$/).first().innerText();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  assert.deepEqual(page.problems, []);
});

test("the app signs in with the address and password shown, and is then a device on the page", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/immich`);
  await page.getByRole("link", { name: /Family photos/ }).click();
  await page.getByPlaceholder("My phone").fill("Pixel");
  await page.getByRole("button", { name: "Create app password" }).click();
  const shown = page.getByRole("status").filter({ hasText: "It is shown only once" });
  const password = await shown.locator("code").innerText();
  const email = /with (\S+@\S+) and/.exec(await shown.innerText())[1];
  assert.equal((await as()("POST", "/auth/login", { email, password: "not it" })).status, 401);
  const session = await as()("POST", "/auth/login", { email, password });
  assert.equal(session.status, 201);
  app = as(session.body.accessToken);
  assert.equal((await app("GET", "/users/me")).body.email, email);
  assert.ok((await app("POST", "/search/metadata", {})).body.assets.count > 0);
  await page.reload();
  await page.getByRole("button", { name: /^Sign out / }).waitFor();
});

test("a link made in the app opens at the address it gives, and is in the console's list", async () => {
  const [photo] = (await app("POST", "/search/metadata", {})).body.assets.items;
  const album = (await app("POST", "/albums", { albumName: "Lisbon", assetIds: [photo.id] })).body;
  const link = await app("POST", "/shared-links", { type: "ALBUM", albumId: album.id, slug: "lisbon", description: "From the app" });
  assert.equal(link.status, 201);
  // Where the app says it is: after the address in the server's config, or the host alone without one.
  const { externalDomain } = (await app("GET", "/server/config")).body;
  const ways = [`${externalDomain || new URL(address).origin}/share/${link.body.key}`, `${externalDomain || new URL(address).origin}/s/lisbon`];
  for (const at of ways) {
    const guest = await open(browser, { who: null, viewport: PHONE });
    assert.equal((await guest.goto(at)).status(), 200);
    await guest.getByRole("heading", { name: "Lisbon" }).waitFor();
    await settle(guest);
    assert.equal(await guest.locator("img").count(), 1);
    assert.ok(await guest.locator("img").first().evaluate((i) => i.naturalWidth > 0), "its picture is there");
  }
  const page = await open(browser);
  await page.goto(`${AT}/sharing`);
  await page.getByRole("button", { name: "Change the link to Lisbon" }).waitFor();
  // The console's own page for links opens it as well: a link is PixelRoll's.
  const guest = await open(browser, { who: null });
  await guest.goto(`${AT.replace("/orgs/home", "")}/share#${link.body.key}`);
  await guest.getByRole("heading", { name: "Lisbon" }).waitFor();
  // A new link in its place ends the app's addresses too, the one in words among them.
  await page.getByRole("button", { name: "New link to Lisbon in its place" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Make new link" }).click();
  await page.getByText("Your new link is ready").waitFor();
  for (const at of ways) assert.equal((await fetch(at)).status, 404, at);
});

test("what a server shows, pausing and deleting it take effect in the app at once", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/immich`);
  await page.getByRole("link", { name: /Family photos/ }).click();
  const count = async () => (await app("POST", "/search/metadata", {})).body.assets.count;
  const had = await count();
  // All but the empty one are taken off, and put back.
  const shown = page.getByRole("checkbox", { name: /\((?:yours|shared)/, checked: true });
  await shown.first().waitFor();
  const others = [];
  for (const box of await shown.all()) {
    const name = await box.evaluate((b) => document.getElementById(b.getAttribute("aria-labelledby")).innerText);
    if (!name.startsWith("Holidays")) others.push(name);
  }
  assert.ok(others.length > 0);
  for (const name of others) await page.getByRole("checkbox", { name, exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved.").waitFor();
  assert.equal(await count(), 0);
  for (const name of others) await page.getByRole("checkbox", { name, exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved.").waitFor();
  await settle(page);
  assert.equal(await count(), had);

  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByText(/^Paused\. /).waitFor();
  assert.equal((await app("GET", "/users/me")).status, 503);
  await page.getByRole("button", { name: "Resume" }).click();
  await page.getByText(/^Resumed\. /).waitFor();
  assert.equal((await app("GET", "/users/me")).status, 200);

  const photos = await say("GET", "/photos/statistics");
  await page.getByRole("button", { name: "Delete server" }).click();
  const ask = page.getByRole("dialog");
  await ask.getByRole("button", { name: "Delete server" }).click();
  await page.getByText("No Immich server yet").waitFor();
  assert.equal((await app("GET", "/users/me")).status, 404);
  assert.deepEqual(await say("GET", "/photos/statistics"), photos);
  assert.deepEqual(page.problems, []);
});
