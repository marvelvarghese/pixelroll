// Storage, end to end in a browser (PXC1): against the real Workers' code with
// providers in memory. Each test leaves the stack as the next one can use it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, PHONE, act, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const api = async (path, who = "usr_owner") => (await (await fetch(`${API}/v1/organizations/${ORG}${path}`, { headers: { authorization: `Bearer ${who}` } })).json()).data;
const number = async (page, id) => Number((await page.getByTestId(id).innerText()).replace(/\D/g, ""));

/** Until every photo has the copies it should. */
const quiet = async () => {
  for (let i = 0; i < 100 && (await api("/storage/health")).repairs.waiting > 0; i++) await new Promise((r) => setTimeout(r, 300));
};

let browser;
before(async () => (browser = await chromium.launch()));
after(async () => (await act("hold"), browser.close()));

test("a person signs in to Google Drive, makes it a backup, and sees its space and health", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage`);
  await page.getByRole("link", { name: "Add storage" }).click();
  await page.getByRole("link", { name: "Google Drive", exact: true }).click();
  await page.getByRole("button", { name: "Sign in to Google Drive" }).click();
  // Google's page says yes and sends the browser back.
  await page.getByRole("heading", { name: "Finish connecting Google Drive" }).waitFor();
  assert.equal(new URL(page.url()).search, "", "the credential's ref does not stay in the address");
  await page.getByLabel("Yes, as a backup").check();
  await page.getByRole("button", { name: "Add Google Drive" }).click();
  await page.getByRole("heading", { level: 1, name: "Google Drive" }).waitFor();
  await page.getByText(/^Google Drive · asha@example\.com/).waitFor();
  await page.getByText("Healthy").waitFor();
  await page.getByRole("button", { name: "Check now" }).click();
  await page.getByText(/Google Drive works and answered in/).waitFor();
  await page.getByText(/of 14 GB/).first().waitFor();
  assert.deepEqual(page.problems, []);
});

test("a service nobody has set up says so, and offers others", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage/new?with=dropbox`);
  await page.getByText("Dropbox is not set up on this PixelRoll yet").waitFor();
  await page.getByRole("link", { name: "Cloudflare R2" }).click();
  await page.getByRole("heading", { name: "Connect Cloudflare R2" }).waitFor();
});

test("a bucket's form says what is wrong where it is wrong, and a refused key keeps what was typed", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage/new?with=s3-compatible.other`);
  const go = page.getByRole("button", { name: "Connect Another S3-compatible service" });
  await go.click();
  await page.getByText("Enter the endpoint.").waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "key-endpoint");
  await page.getByLabel("Endpoint").fill("https://attic.test");
  await page.getByLabel("Bucket").fill("photos");
  await page.getByLabel("Access key ID").fill("AKIAWRONG");
  await page.getByLabel("Secret access key").fill("secret-secret");
  await page.getByLabel("Name (optional)").fill("Attic");
  await go.click();
  await page.getByText(/didn't accept a test file/).waitFor();
  assert.equal(await page.getByLabel("Bucket").inputValue(), "photos");
  await page.getByLabel("Access key ID").fill("AKIAGOOD");
  await page.getByLabel("as a spare").check();
  await go.click();
  await page.getByRole("heading", { level: 1, name: "Attic" }).waitFor();
});

test("health shows the API's numbers, down to the last copy, and they go back when it is repaired", async () => {
  await quiet();
  await act("hold", { what: "transfers" });
  const harmed = await act("harm", { name: "b2", count: 3 });
  assert.equal(harmed, 3);
  const page = await open(browser);
  await page.goto(`${AT}/storage/health`);
  await page.getByRole("button", { name: "Check all copies" }).click();
  await page.getByRole("button", { name: "Check them" }).click();
  await page.getByText(/3 missing/).waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => Number(document.querySelector("[data-testid=missing]")?.textContent) + Number(document.querySelector("[data-testid=last-copy]")?.textContent) > 0, null, { timeout: 15_000 });
  const h = await api("/storage/health");
  assert.equal(h.replicas.lastCopy + h.replicas.underReplicated, 3);
  assert.deepEqual([await number(page, "last-copy"), await number(page, "missing"), await number(page, "lost")], [h.replicas.lastCopy, h.replicas.underReplicated, h.replicas.lost]);
  // The photos behind a reason are shown, to somebody who may see them.
  await page.getByRole("button", { name: /Show photos: A copy is missing/ }).click();
  await page.getByRole("link", { name: /missing$/ }).first().waitFor();
  await act("hold");
  await page.getByText("Nothing is waiting.").waitFor({ timeout: 30_000 });
  assert.equal(await number(page, "last-copy"), 0);
  assert.equal(await number(page, "missing"), 0);
});

test("a pool is made, refused without members, and rebalanced after asking", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage/pools`);
  await page.getByRole("button", { name: "New pool" }).first().click();
  await page.getByRole("button", { name: "Make pool" }).click();
  await page.getByText("Choose at least one connection.").waitFor();
  await page.getByLabel("Name").fill("Ours");
  await page.getByText("Family R2", { exact: true }).last().click();
  await page.getByText("NAS in the hall", { exact: true }).last().click();
  await page.getByRole("button", { name: "Make pool" }).click();
  await page.getByRole("heading", { name: "Ours" }).waitFor();
  await page.getByRole("button", { name: "Rebalance Ours" }).click();
  await page.getByRole("button", { name: "Rebalance", exact: true }).click();
  await page.getByText("Rebalancing Ours", { exact: true }).first().waitFor();
  await page.getByText(/Done\.|Nothing had to move/).waitFor({ timeout: 20_000 });
  assert.equal((await api("/storage/pools")).length, 1);
});

test("a connection is emptied while one looks on, and only then removed", async () => {
  const { connections } = await act("state");
  await act("hold", { what: "transfers" });
  const page = await open(browser);
  await page.goto(`${AT}/storage/${connections.b2.id}`);
  await page.getByRole("button", { name: "Empty it" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/move to your other storage/).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Cancel", "the safe answer has the focus");
  await dialog.getByRole("button", { name: "Empty it" }).click();
  await page.getByText(/files moved, .* to go/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Remove" }).count(), 0);
  await act("hold");
  await page.getByText("It is empty. No photo counts on it any more.").waitFor({ timeout: 60_000 });
  // The last upload there was minutes ago, not seconds.
  await act("pass", { ms: 120_000 });
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await page.waitForURL(`${AT}/storage`);
  await settle(page);
  assert.equal(await page.getByRole("link", { name: "Backblaze" }).count(), 0);
  const h = await api("/storage/health");
  assert.deepEqual([h.replicas.lastCopy, h.replicas.lost], [0, 0]);
});

test("a member sees how storage is doing, and nothing to change it with", async () => {
  const { connections } = await act("state");
  const page = await open(browser, { who: "usr_viewer" });
  await page.goto(`${AT}/storage`);
  await page.getByText(/Only owners and admins of this workspace can change it/).waitFor();
  assert.equal(await page.getByRole("link", { name: "Add storage" }).count(), 0);
  await page.goto(`${AT}/storage/${connections.r2.id}`);
  await page.getByRole("heading", { level: 1, name: "Family R2" }).waitFor();
  for (const name of ["Check now", "Pause", "Empty it", "Remove", "Save"]) assert.equal(await page.getByRole("button", { name }).count(), 0, name);
  await page.goto(`${AT}/storage/transfers`);
  await page.getByText(/only owners and admins/).waitFor();
  await page.goto(`${AT}/storage/${connections.r2.id}/files`);
  await page.getByText(/only owners and admins/).waitFor();
  assert.deepEqual(page.problems, []);
});

test("a folder the phone fills is added, and removed with a yes", async () => {
  const headers = { authorization: "Bearer usr_owner" };
  const O = `${API}/v1/organizations/org_588df0a755204f96a6bf0da326e9daa0`;
  const get = async (path) => (await (await fetch(`${O}${path}`, { headers })).json()).data;
  const c = (await api("/storage/connections")).find((x) => x.access !== "app");
  const page = await open(browser);
  await page.goto(`${AT}/storage/${c.id}`);
  await page.getByLabel("Folder", { exact: true }).fill("Pictures/Camera Roll/");
  await page.getByRole("button", { name: "Add folder" }).click();
  const list = page.getByRole("list", { name: "Camera folders" });
  await list.getByText("Pictures/Camera Roll", { exact: true }).first().waitFor();
  assert.deepEqual((await get("/photos/camera-folders")).map((f) => [f.connectionId, f.folder, f.state]), [[c.id, "Pictures/Camera Roll", "on"]]);
  await page.getByLabel("Folder", { exact: true }).fill("Pictures/Camera Roll");
  await page.getByRole("button", { name: "Add folder" }).click();
  await page.getByText("That folder is set up for this library already.").waitFor();
  await list.getByRole("button", { name: /^Remove/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await list.waitFor({ state: "detached" });
  assert.deepEqual(await get("/photos/camera-folders"), []);
});

test("when it cannot be counted how many copies there are, no page says that all is well", async () => {
  const page = await open(browser);
  await page.route(`${API}/**/storage/health`, async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    return r.fulfill({ response: res, json: { ...j, data: { ...j.data, status: "degraded", connections: null, replicas: null, repairs: null, lastScrub: null } } });
  });
  for (const path of ["/storage", "/storage/health"]) {
    await page.goto(`${AT}${path}`);
    await page.getByText("Could not check just now").waitFor();
    for (const id of ["last-copy", "missing", "lost"]) assert.equal(await page.getByTestId(id).innerText(), "?");
    assert.equal(await page.getByText(/Every photo has|Nothing is waiting/).count(), 0);
  }
  await page.getByText("Could not count them.").waitFor();
  assert.deepEqual(page.problems, []);
});

test("a service that nobody registered yet is shown as such, and is no link; what works comes first", async () => {
  // The local stack has an app for Google Drive and for none of the others.
  for (const viewport of [undefined, PHONE]) {
    const page = await open(browser, viewport ? { viewport, theme: "dark" } : {});
    await page.goto(`${AT}/storage/new`);
    const later = page.getByRole("region", { name: "Not available yet" });
    await later.waitFor();
    assert.deepEqual(await later.getByRole("listitem").allInnerTexts(), ["Dropbox", "OneDrive", "Box", "pCloud"]);
    assert.equal(await later.getByRole("link").count(), 0);
    assert.equal(await page.getByRole("region", { name: "Cloud drives" }).getByRole("link").count(), 1);
    assert.equal(await page.locator("main section h2").last().innerText(), "Not available yet");
    assert.deepEqual([...(await faults(page)), ...page.problems], []);
    await page.getByLabel("Find a service").fill("drop");
    assert.deepEqual(await later.getByRole("listitem").allInnerTexts(), ["Dropbox"]);
    // By its address all the same: what to do instead, and no sign-in to press.
    await page.goto(`${AT}/storage/new?with=dropbox`);
    await page.getByText("Dropbox is not set up on this PixelRoll yet").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Sign in/ }).count(), 0);
    await page.context().close();
  }
});

test("a server that takes no file over 2 GB says so where it is connected, and one that does not is not said to", async () => {
  const page = await open(browser, { viewport: PHONE });
  await page.goto(`${AT}/storage/new?with=webdav.synology`);
  await page.getByText("Takes files of up to 2 GB.").waitFor();
  assert.deepEqual([...(await faults(page)), ...page.problems], []);
  await page.goto(`${AT}/storage/new?with=webdav.nextcloud`);
  await page.getByRole("button", { name: "Connect Nextcloud" }).waitFor();
  assert.equal(await page.getByText(/Takes files of up to/).count(), 0);
});

/** The list of services, with these answers about signing in; `undefined` takes them away. */
const saying = (page, about) => page.route(`${API}/**/storage/providers`, async (r) => {
  if (r.request().method() === "OPTIONS") return r.continue();
  const res = await r.fetch();
  const j = await res.json();
  return r.fulfill({ response: res, json: { ...j, data: j.data.map(({ available, ...m }) => {
    const levels = about?.[m.id];
    const access = m.access.map(({ available: _, ...a }) => (levels ? { ...a, available: levels.includes(a.id) } : a));
    return { ...m, access, ...(levels ? { available: levels.length > 0 } : {}) };
  }) } });
});

test("one level of access without an app of its own cannot be chosen, and the other is", async () => {
  const page = await open(browser);
  await saying(page, { dropbox: ["full"] });
  await page.goto(`${AT}/storage/new?with=dropbox`);
  const app = page.getByRole("radio", { name: /^Only PixelRoll's folder/ });
  await app.waitFor();
  assert.deepEqual([await app.isDisabled(), await page.getByRole("radio", { name: /^Read the whole Dropbox/ }).isChecked()], [true, true]);
  await page.getByText("Not available yet").waitFor();
  assert.deepEqual([...(await faults(page)), ...page.problems], []);
});

test("where the server does not say, everything can be tried, and the sign-in tells", async () => {
  const page = await open(browser);
  await saying(page, undefined);
  await page.goto(`${AT}/storage/new`);
  await page.getByRole("link", { name: "OneDrive" }).click();
  assert.equal(await page.getByText("Not available yet").count(), 0);
  await page.getByRole("button", { name: "Sign in to OneDrive" }).click();
  await page.getByText("OneDrive is not set up on this PixelRoll yet").waitFor();
});

test("a drive that is connected already stays, and opens, when its app is gone", async () => {
  const page = await open(browser);
  const drive = (await api("/storage/connections")).find((c) => c.provider === "google-drive");
  assert.ok(drive, "an earlier test connected one");
  await saying(page, { "google-drive": [] });
  await page.goto(`${AT}/storage`);
  await page.getByRole("link", { name: drive.label }).click();
  await page.getByRole("heading", { level: 1, name: drive.label }).waitFor();
  await page.getByRole("link", { name: "Browse files" }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Pause" }).isEnabled());
  await page.goto(`${AT}/storage/new`);
  await page.getByRole("region", { name: "Not available yet" }).getByText("Google Drive").waitFor();
});
