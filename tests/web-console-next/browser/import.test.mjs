// Bringing photos in, end to end in a browser (PXM): from a folder, a Takeout,
// another Immich server and Google Photos.
//   SCENE=demo PHOTOS=3
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, PHONE, act, chromium, faults, open } from "./lib.mjs";

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

const KEY = "immich-key-that-nobody-may-see";
const files = (page) => page.getByRole("region", { name: "Files" });
const begin = async (kind, how) => {
  const page = await open(browser, how);
  await page.goto(`${AT}/import`);
  await page.getByRole("radio", { name: new RegExp(`^${kind}`) }).check();
  return page;
};

test("a folder's photos appear where they are, and what was left out says why", async () => {
  const page = await begin("A folder on your storage");
  await page.getByRole("button", { name: "Old camera" }).click();
  await page.getByRole("button", { name: "Lofoten" }).waitFor();
  await page.getByText("If you delete one there yourself").waitFor();
  await page.getByRole("button", { name: "Add these photos" }).click();
  await page.getByRole("heading", { level: 1, name: "Old camera on Family R2" }).waitFor();
  await page.getByText("6 added, 1 left out").waitFor();
  await page.getByText("Done", { exact: true }).waitFor();
  await files(page).getByText("The file is empty").waitFor();
  await files(page).getByRole("button", { name: /^Added/ }).click();
  await files(page).getByRole("link", { name: "Old camera/Lofoten/DSC0300.jpg" }).click();
  await page.getByRole("dialog").getByRole("img").first().waitFor();
  assert.deepEqual(page.problems, []);
});

test("an import is undone only after saying what that means, and can be found again", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/import`);
  await page.getByRole("link", { name: "Old camera on Family R2" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("dialog").getByText("The files stay in their folder, unchanged.").waitFor();
  await page.getByRole("button", { name: "Undo the import" }).click();
  await page.getByText("6 in the trash").waitFor();
  await page.getByText("Undone", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Undo" }).count(), 0);
  assert.deepEqual(page.problems, []);
});

test("a Takeout comes in with its album, and a ZIP that is no good is named", async () => {
  const page = await begin("Google Takeout");
  await page.getByRole("button", { name: "Google", exact: true }).click();
  await page.getByText("files directly in here").waitFor();
  await page.getByRole("button", { name: "Import these ZIP files" }).click();
  await page.getByText("2 added, 1 left out").waitFor();
  await files(page).getByText("Damaged: get this file again").waitFor();
  await page.goto(`${AT}/albums`);
  await page.getByText("By the sea").first().waitFor();
  assert.deepEqual(page.problems, []);
});

test("a server is checked before anything is imported, and its key can be given again", async () => {
  const page = await begin("Another Immich server");
  await page.getByLabel("Server address").fill("https://immich.test");
  await page.getByLabel("API key").fill("not-the-right-key");
  await page.getByRole("button", { name: "Check the server" }).click();
  await page.getByRole("alert").getByText("does not take this API key").waitFor();
  await page.getByLabel("API key").fill(KEY);
  await page.getByRole("button", { name: "Check the server" }).click();
  await page.getByText("Ann on Immich 4.0.1").waitFor();
  // Another address is another server: what was found is not true of it.
  await page.getByLabel("Server address").fill("https://immich.test/");
  assert.equal(await page.getByText("Ann on Immich 4.0.1").count(), 0);
  await page.getByRole("button", { name: "Check the server" }).click();
  await page.getByRole("button", { name: "Start importing" }).waitFor();
  await act("slow", { ms: 400 });
  await page.getByRole("button", { name: "Start importing" }).click();
  await page.getByRole("heading", { level: 1, name: "Immich at immich.test" }).waitFor();
  await act("immichKey", { key: "another-key" });
  await page.getByText("It stopped").waitFor();
  await act("slow", { ms: 0 });
  await act("immichKey", { key: "a-new-key-for-it" });
  await page.getByLabel("API key").fill("a-new-key-for-it");
  await page.getByRole("button", { name: "Go on" }).click();
  await page.getByText("4 added").waitFor();
  await page.goto(`${AT}/albums`);
  await page.getByText("From the old server").first().waitFor();
  assert.deepEqual(page.problems, []);
});

test("Google Photos: signs in, waits for the choice, and goes on by itself", async () => {
  const page = await begin("Choose from Google Photos");
  await page.getByRole("button", { name: "Sign in to Google" }).click();
  await page.getByRole("heading", { level: 1, name: "Google Photos of asha@example.com" }).waitFor();
  assert.equal(new URL(page.url()).search, "", "the sign-in's ref does not stay in the address");
  const link = page.getByRole("link", { name: "Open Google Photos" });
  assert.match(await link.getAttribute("href"), /^https:\/\/photos\.google\.com\/picker\/.*\/autoclose$/);
  await page.getByText("Waiting for you to choose").waitFor();
  await act("chose");
  await page.getByText("1 added").waitFor();
  assert.equal(await link.count(), 0);
  assert.deepEqual(page.problems, []);
});

test("somebody who does not run the workspace is told what they can import", async () => {
  const page = await begin("A folder on your storage", { who: "usr_viewer" });
  await page.getByText("Only owners and admins of this workspace can read folders").waitFor();
  assert.equal(await page.getByRole("button", { name: "Add these photos" }).isDisabled(), true);
  await page.getByRole("radio", { name: /^Another Immich server/ }).check();
  assert.equal(await page.getByRole("button", { name: "Check the server" }).isDisabled(), false);
});

test("an encrypted library is not offered, and what was chosen for it goes nowhere else", async () => {
  const page = await open(browser);
  let sealed = null;
  await page.route("**/photos/tenants**", async (r) => {
    const res = await r.fetch();
    const j = await res.json();
    sealed ??= j.data.libraries[0].id;
    return r.fulfill({ response: res, json: { ...j, data: { ...j.data, libraries: j.data.libraries.map((l) => (l.id === sealed ? { ...l, encryption: { keyId: "0123456789abcdef" } } : { ...l, encryption: null })) } } });
  });
  const posts = [];
  page.on("request", (r) => r.method() === "POST" && /\/imports$/.test(r.url()) && posts.push(r.url()));
  await page.goto(`${AT}/import`);
  await page.getByText(/^Encrypted libraries are not offered here|^Your libraries are encrypted/).waitFor();
  await page.goto(`${AT}/import?library=${sealed}&provider=google-photos&storageCredential=isc_${"a".repeat(32)}`);
  await page.getByText("photos cannot be added to the library you chose any more").waitFor();
  assert.deepEqual(posts, []);
  assert.deepEqual(page.problems, []);
});

test("Google Photos cannot be chosen where nobody registered it, and says so", async () => {
  const page = await open(browser, { viewport: PHONE });
  await page.route("**/imports/sources", async (r) => {
    if (r.request().method() === "OPTIONS") return r.continue();
    const res = await r.fetch();
    const j = await res.json();
    return r.fulfill({ response: res, json: { ...j, data: j.data.map((s) => (s.kind === "picker" ? { ...s, available: false } : s)) } });
  });
  await page.goto(`${AT}/import`);
  await page.getByText("Not available yet").waitFor();
  const all = page.getByRole("group", { name: "Where are they now?" }).getByRole("radio");
  assert.deepEqual(await all.evaluateAll((e) => e.map((x) => [x.value, x.disabled])), [["takeout", false], ["immich", false], ["folder", false], ["picker", true]]);
  assert.deepEqual([...(await faults(page)), ...page.problems], []);
});
