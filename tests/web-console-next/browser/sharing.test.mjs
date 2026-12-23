// Albums, partners and shared links, end to end in a browser (PXC-8). With
// people to share with, so without the single-person mode:
//   SCENE=demo PHOTOS=20 SOLO_MODE=false, freshly started
import assert from "node:assert/strict";
import { mkdtempSync, truncateSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { API, AT, CONSOLE, PHONE, act, chromium, open } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const call = async (method, path, body, who = "usr_owner") => {
  const r = await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return (await r.json()).data;
};
const tiles = (page) => page.locator("[data-photo^=ast_]");
const choose = async (page, trigger, option) => {
  await page.getByLabel(trigger, { exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC", "base64");

let browser;
let album;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

test("photos chosen in the timeline make an album, which another person then sees and comments on", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  await tiles(page).nth(0).click();
  await tiles(page).nth(4).click({ modifiers: ["Shift"] });
  await page.getByRole("region", { name: "Chosen photos" }).getByRole("button", { name: "Add to album" }).click();
  await page.getByLabel("New album").fill("<b>Lisbon</b>");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByText("5 photos added to <b>Lisbon</b>").first().waitFor();
  [album] = await call("GET", "/photos/albums");
  assert.deepEqual([album.name, album.assetCount], ["<b>Lisbon</b>", 5]);

  await page.goto(`${AT}/albums/${album.id}`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByLabel("Share with", { exact: true }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Share", exact: true }).click();
  await page.getByText(/can see this album now/).first().waitFor();
  const { members } = await call("GET", `/photos/albums/${album.id}`);
  assert.equal(members.length, 1);

  const guest = await open(browser, { who: members[0].userId });
  await guest.goto(`${AT}/albums`);
  await guest.getByRole("region", { name: "Shared with you" }).getByRole("link").click();
  await tiles(guest).first().click();
  await guest.getByRole("button", { name: "Show details" }).click();
  // Where the owner keeps files is not for a guest.
  assert.equal(await guest.getByRole("region", { name: "Copies" }).count(), 0);
  assert.equal(await guest.getByRole("button", { name: "Move to trash" }).count(), 0);
  const talk = guest.getByRole("region", { name: "Comments on this photo" });
  await talk.getByLabel("Your comment").fill("What a view");
  await talk.getByRole("button", { name: "Post" }).click();
  await talk.getByText("What a view").waitFor();
  await talk.getByRole("button", { name: /^Like/ }).click();
  await talk.getByRole("button", { name: /1 like/ }).waitFor();
  assert.deepEqual((await call("GET", `/photos/albums/${album.id}/activities`)).map((a) => [a.kind, a.userId]), [["comment", members[0].userId], ["like", members[0].userId]]);
  await guest.goto(`${AT}/photos`);
  await guest.getByText(/No photos yet/).waitFor();
  assert.deepEqual([...page.problems, ...guest.problems], []);
});

test("photos taken out of an album stay in the library, and Undo puts them back", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/albums/${album.id}`);
  await page.getByRole("button", { name: "Choose", exact: true }).click();
  await tiles(page).nth(0).click();
  await page.getByRole("region", { name: "Chosen photos" }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove from this album" }).click();
  await page.getByText("1 photo taken out of the album").first().waitFor();
  assert.equal((await call("GET", `/photos/albums/${album.id}`)).assetCount, 4);
  await page.getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(() => document.querySelectorAll("[data-photo^=ast_]").length === 5);
  assert.equal((await call("GET", `/photos/albums/${album.id}`)).assetCount, 5);
  assert.equal((await call("GET", "/photos/trash")).length, 0);
});

test("a link with a password: shown once, opened by a visitor, and closed when it is deleted", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/albums/${album.id}`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Make a link" }).click();
  await page.getByLabel("Password").fill("abc");
  await page.getByRole("button", { name: "Make link" }).click();
  await page.getByText("Use 4 to 200 characters.").waitFor();
  await page.getByLabel("Password").fill("open sesame");
  assert.equal(await page.getByLabel("Allow downloads").isDisabled(), true, "an original says what the link does not");
  await page.getByLabel("Let visitors add photos").click();
  await page.getByRole("button", { name: "Make link" }).click();
  const address = await page.getByLabel("The link").inputValue();
  assert.match(address, new RegExp(`^${CONSOLE}/share#[A-Za-z0-9_-]{43}$`));
  await page.getByRole("button", { name: "Done" }).click();

  const key = address.split("#")[1];
  const guest = await open(browser, { who: null, viewport: PHONE });
  const asked = [];
  guest.on("request", (r) => asked.push({ url: r.url(), referer: r.headers().referer ?? "" }));
  await guest.goto(address);
  await guest.getByLabel("Password").fill("wrong one");
  await guest.getByRole("button", { name: "Open" }).click();
  await guest.getByText("That is not the password.").first().waitFor();
  await guest.getByLabel("Password").fill("open sesame");
  await guest.getByRole("button", { name: "Open" }).click();
  await guest.getByRole("heading", { name: "<b>Lisbon</b>" }).waitFor();
  await tiles(guest).first().click();
  const title = await guest.getByRole("dialog").getByRole("heading").innerText();
  assert.equal(title, "Photo 1", "no name, no date");
  await guest.getByRole("button", { name: "Next photo" }).click();
  await guest.getByRole("heading", { name: "Photo 2" }).waitFor();
  assert.equal(await guest.getByRole("link", { name: "Download" }).count(), 0);
  await guest.keyboard.press("Escape");
  await guest.getByTestId("contribute-input").setInputFiles({ name: "Gift.png", mimeType: "image/png", buffer: png });
  await guest.getByText("1 photo added. Thank you.").waitFor();
  // Too large for a link: said at once, with what to do, and not sent to be refused.
  const folder = mkdtempSync(join(tmpdir(), "pixelroll-link-"));
  const film = join(folder, "Long film.mp4");
  writeFileSync(film, "");
  truncateSync(film, 96 * 1024 * 1024);
  const posts = [];
  guest.on("request", (r) => r.method() === "POST" && /\/assets$/.test(r.url()) && posts.push(r.url()));
  await guest.getByTestId("contribute-input").setInputFiles(film);
  await guest.getByText("Long film.mp4: Over 95 MB, the most a link takes. Give it to whoever sent you this link.").waitFor();
  assert.deepEqual(posts, []);
  rmSync(folder, { recursive: true });
  await guest.getByText("6 photos").first().waitFor();
  // The key goes to the API alone: not to the console's own server, and not as where the visitor came from.
  assert.deepEqual(asked.filter((a) => a.url.startsWith(CONSOLE) && a.url.includes(key)), []);
  assert.deepEqual(asked.filter((a) => a.referer.includes(key)), []);
  assert.deepEqual(asked.filter((a) => /[?&]pass=/.test(a.url)), [], "a picture's address does not carry the pass");
  assert.deepEqual(guest.problems, []);

  await page.goto(`${AT}/sharing`);
  await page.getByText(/password · visitors can add photos · 1 photo added by visitors/).waitFor();
  await page.getByRole("button", { name: /^Delete the link/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete link" }).click();
  await page.getByText("Link deleted").first().waitFor();
  await guest.reload();
  await guest.getByText("This link does not work").waitFor();
  assert.deepEqual(page.problems, []);
});

test("a link to chosen photos with details and downloads; a new link ends the old one", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await tiles(page).nth(1).click();
  await page.getByRole("button", { name: "Share with a link" }).click();
  await page.getByRole("checkbox", { name: "Show details" }).click();
  await page.getByLabel("Allow downloads").click();
  await choose(page, "Works until", "You delete it");
  await page.getByRole("button", { name: "Make link" }).click();
  const first = await page.getByLabel("The link").inputValue();
  await page.getByRole("button", { name: "Done" }).click();

  // Somebody signed in is a visitor here all the same.
  const guest = await open(browser, { who: "usr_viewer" });
  const sent = [];
  guest.on("request", (r) => r.url().startsWith(`${API}/v1/public`) && sent.push(r.headers().authorization));
  await guest.goto(first);
  await tiles(guest).first().click();
  assert.match(await guest.getByRole("dialog").getByRole("heading").innerText(), /^Photo 1, \d+ \w+ \d{4}.*\.jpg$/);
  const link = await guest.getByRole("link", { name: "Download" }).getAttribute("href");
  assert.equal((await fetch(link)).status, 200);
  assert.deepEqual([...new Set(sent)], [undefined]);

  await page.goto(`${AT}/sharing`);
  await page.getByRole("button", { name: /^New link/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Make new link" }).click();
  const second = await page.getByLabel("The link").inputValue();
  assert.notEqual(second, first);
  await guest.goto("about:blank");
  await guest.goto(first);
  await guest.getByText("This link does not work").waitFor();
  await guest.goto("about:blank");
  await guest.goto(second);
  await tiles(guest).first().waitFor();
  await guest.goto(`${CONSOLE}/share`);
  await guest.getByText("This link does not work").waitFor();
});

test("a partner sees the timeline until sharing stops", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/sharing`);
  await page.getByLabel("Share your timeline with").click();
  await page.getByRole("option").first().click();
  await page.getByRole("button", { name: "Share all my photos" }).click();
  await page.getByText(/sees your photos now/).first().waitFor();
  const [{ userId }] = (await call("GET", "/photos/partners")).sharedWith;
  const partner = await open(browser, { who: userId });
  await partner.goto(`${AT}/sharing`);
  await partner.getByRole("switch").click();
  await partner.getByText("Among your own photos now").first().waitFor();
  await partner.goto(`${AT}/photos`);
  await tiles(partner).first().waitFor();
  await partner.getByLabel("Whose photos").waitFor();
  await page.getByRole("button", { name: /^Stop sharing with/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop sharing" }).click();
  await page.getByText("Stopped sharing").first().waitFor();
  await partner.reload();
  await partner.getByText("No photos yet").waitFor();
  assert.deepEqual([...page.problems, ...partner.problems], []);
});

test("an album that is deleted is gone, its photos are not", async () => {
  const page = await open(browser);
  const before = (await call("GET", "/photos/statistics")).timeline.total;
  await page.goto(`${AT}/albums/${album.id}`);
  await page.getByRole("button", { name: "More for this album" }).click();
  await page.getByRole("menuitem", { name: "Delete album" }).click();
  await page.getByText("The photos stay.").waitFor();
  await page.getByRole("button", { name: "Delete album" }).click();
  await page.waitForURL(/\/albums$/);
  await page.getByText("No albums yet").waitFor();
  assert.equal((await call("GET", "/photos/statistics")).timeline.total, before);
  await page.goto(`${AT}/albums/${album.id}`);
  await page.getByText("Could not find this album").waitFor();
});

test("with a password, a ZIP and a video go by a ticket; a ticket that is over is asked for again, once", async () => {
  const all = await call("POST", "/photos/search", {});
  const film = all.find((a) => a.kind === "video");
  const shared = await call("POST", "/photos/shared-links", { assetIds: [film.id, all.find((a) => a.kind === "image").id], password: "open sesame", showMetadata: true, allowDownload: true });
  const plain = await call("POST", "/photos/shared-links", { assetIds: [film.id], showMetadata: true, allowDownload: true });
  const zipOf = async (page) => {
    const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download all" }).click()]);
    assert.match(zip.suggestedFilename(), /\.zip$/);
    assert.equal(await zip.failure(), null);
    return zip.url();
  };

  // Without a password there is no ticket, and none is asked for.
  const anyone = await open(browser, { who: null });
  const plainly = [];
  anyone.on("request", (r) => plainly.push(r.url()));
  await anyone.goto(`${CONSOLE}/share#${plain.key}`);
  assert.doesNotMatch(await zipOf(anyone), /[?]/);
  await tiles(anyone).first().click();
  await anyone.waitForFunction(() => document.querySelector("video")?.readyState >= 1);
  assert.deepEqual(plainly.filter((u) => /ticket/.test(u)), []);

  const guest = await open(browser, { who: null });
  const asked = [];
  let pass = null;
  guest.context().on("request", (r) => {
    asked.push({ url: r.url(), referer: r.headers().referer ?? "" });
    pass = r.headers()["x-share-pass"] ?? pass;
  });
  await guest.goto(`${CONSOLE}/share#${shared.key}`);
  await guest.getByLabel("Password").fill("open sesame");
  await guest.getByRole("button", { name: "Open" }).click();
  await tiles(guest).first().waitFor();
  assert.equal(asked.some((a) => a.url.endsWith(":tickets")), false, "not before a file is wanted");
  assert.match(await zipOf(guest), /[?]ticket=/);

  // What plays is ten minutes of silence, of which the first four are loaded; the
  // rest is wanted once the ticket is over. Whether it is, the API itself says.
  const sound = Buffer.alloc(44 + 600 * 8000, 128);
  sound.write("RIFF", 0); sound.writeUInt32LE(sound.length - 8, 4); sound.write("WAVEfmt ", 8); sound.writeUInt32LE(16, 16);
  sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22); sound.writeUInt32LE(8000, 24); sound.writeUInt32LE(8000, 28);
  sound.writeUInt16LE(1, 32); sound.writeUInt16LE(8, 34); sound.write("data", 36); sound.writeUInt32LE(sound.length - 44, 40);
  let asks = 0;
  const said = [];
  await guest.route(/\/playback[?]ticket=/, async (r) => {
    const n = ++asks;
    const real = await fetch(r.request().url());
    await real.body?.cancel();
    said.push(real.status);
    if (real.status !== 200) return r.fulfill({ status: real.status, body: "" });
    const from = Number(/bytes=(\d+)/.exec(r.request().headers().range ?? "")?.[1] ?? 0);
    const to = n === 1 ? 2_000_000 : sound.length;
    return r.fulfill({ status: 206, headers: { "content-type": "audio/wav", "accept-ranges": "bytes", "access-control-allow-origin": "*", "content-range": `bytes ${from}-${to - 1}/${sound.length}` }, body: sound.subarray(from, to) });
  });
  while ((await guest.locator("video").count()) === 0) {
    if ((await guest.getByRole("dialog").count()) === 0) await tiles(guest).first().click();
    else await guest.getByRole("button", { name: "Next photo" }).click();
    await guest.waitForTimeout(300);
  }
  await guest.waitForFunction(() => document.querySelector("video").readyState >= 1);
  const first = await guest.locator("video").getAttribute("src");
  await act("pass", { ms: 60 * 60_000 });
  await guest.evaluate(() => (document.querySelector("video").currentTime = 400));
  await guest.waitForFunction((was) => document.querySelector("video") && document.querySelector("video").getAttribute("src") !== was, first);
  await guest.waitForFunction(() => document.querySelector("video").readyState >= 2 && document.querySelector("video").currentTime >= 399);
  assert.deepEqual([said[0], said[1], said[2]], [200, 401, 200]);
  assert.equal(await guest.getByText("This video cannot be played here.").count(), 0);
  const tickets = () => asked.filter((a) => a.url.endsWith(":tickets")).length;
  const before = tickets();
  // A second time it says so, and does not go on asking.
  await guest.evaluate(() => document.querySelector("video").dispatchEvent(new Event("error")));
  await guest.getByText("This video cannot be played here.").waitFor();
  assert.equal(tickets(), before);

  // A file by itself opens in a tab of its own.
  const [tab] = await Promise.all([guest.waitForEvent("popup"), guest.getByRole("button", { name: "Download" }).click()]);
  await tab.waitForURL(/\/original[?]ticket=/);
  assert.equal((await fetch(tab.url())).status, 200);
  await tab.close();

  assert.ok(pass, "the pass is sent in a header");
  assert.deepEqual(asked.filter((a) => a.url.includes("pass=") || a.url.includes(encodeURIComponent(pass)) || a.url.includes(pass)), [], "never in an address");
  assert.deepEqual(asked.filter((a) => a.referer.includes(shared.key) || a.referer.includes("ticket")), []);
  assert.equal(guest.url().includes(pass), false);

  // Another password: the old pass is over, and it is asked for.
  await call("PATCH", `/photos/shared-links/${shared.id}`, { password: "something else" });
  await guest.keyboard.press("Escape");
  await guest.getByRole("button", { name: "Download all" }).click();
  await guest.getByRole("heading", { name: "These photos have a password" }).waitFor();
});
