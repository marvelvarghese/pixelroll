// axe over every page and dialog of the photos console, in a wide light window
// and a dark phone (PXC-10). It finds what a machine can find; keyboard, focus
// and words are in the other files.
//   SCENE=demo PHOTOS=12     SHOTS=<folder> for pictures
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, CONSOLE, DESKTOP, PHONE, act, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const say = async (method, path, body) => (await (await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()).data;

let browser;
let made;
before(async () => {
  browser = await chromium.launch();
  const photos = await say("POST", "/photos/search", { limit: 50 });
  const ids = photos.map((a) => a.id);
  const album = await say("POST", "/photos/albums", { name: "Lisbon", description: "Four days", assetIds: ids.slice(0, 5) });
  await say("PUT", `/photos/albums/${album.id}/members/usr_viewer`, { role: "viewer" });
  await say("POST", `/photos/albums/${album.id}/activities`, { kind: "comment", text: "Lovely", assetId: ids[0] });
  await say("POST", "/photos/assets:update", { assetIds: ids.slice(0, 1), favourite: true });
  await say("POST", "/photos/assets:trash", { assetIds: ids.slice(-1) });
  const tag = await say("POST", "/photos/tags", { name: "Places/Lisbon" });
  await say("POST", "/photos/tags:assign", { tagIds: [tag.id], assetIds: ids.slice(0, 2) }).catch(() => undefined);
  const link = await say("POST", "/photos/shared-links", { albumId: album.id, showMetadata: true, allowDownload: true, allowUpload: true });
  const locked = await say("POST", "/photos/shared-links", { albumId: album.id, password: "sesame" });
  const { token } = await say("POST", "/invitations", { role: "builder" });
  const { connections, libraryId } = await act("state");
  const [policy] = await say("GET", "/storage/policies");
  const { id: importId } = await say("POST", `/photos/libraries/${libraryId}/imports`, { kind: "folder", connectionId: connections.r2.id, folder: "Old camera" });
  const server = await say("POST", "/immich-servers", { name: "Family photos", libraryIds: [libraryId], access: "everyone" });
  made = { server, ids, album, link, locked, token, con: connections.r2.id, libraryId, policy, importId };
});
after(() => browser.close());

const PAGES = {
  "signing in": () => `${CONSOLE}/login`,
  "no such page": () => `${CONSOLE}/nothing/here`,
  "no such workspace": () => `${CONSOLE}/orgs/nothing-here/photos`,
  "the app asks to sign in": (m) => `${CONSOLE}/immich/authorize?server=${m.server.slug}&redirect_uri=app.immich%3A%2F%2F%2Foauth-callback&state=s`,
  "the app asks for no server": () => `${CONSOLE}/immich/authorize`,
  "an Immich server": (m) => `${AT}/immich/${m.server.id}`,
  "new library": () => `${AT}/libraries/new`,
  "Immich servers": () => `${AT}/immich`,
  AI: () => `${AT}/ai`,
  timeline: () => `${AT}/photos`,
  photo: (m) => `${AT}/photos?photo=${m.ids[0]}`,
  favourites: () => `${AT}/photos/favourites`,
  "archive, empty": () => `${AT}/photos/archive`,
  locked: () => `${AT}/photos/locked`,
  trash: () => `${AT}/photos/trash`,
  search: () => `${AT}/search`,
  "search, found": () => `${AT}/search?kind=image&q=ridge`,
  albums: () => `${AT}/albums`,
  album: (m) => `${AT}/albums/${m.album.id}`,
  import: () => `${AT}/import`,
  "one import": (m) => `${AT}/import/${m.importId}`,
  sharing: () => `${AT}/sharing`,
  people: () => `${AT}/people`,
  libraries: () => `${AT}/libraries`,
  library: (m) => `${AT}/libraries/${m.libraryId}`,
  storage: () => `${AT}/storage`,
  "add storage": () => `${AT}/storage/new`,
  connection: (m) => `${AT}/storage/${m.con}`,
  "connection's files": (m) => `${AT}/storage/${m.con}/files`,
  health: () => `${AT}/storage/health`,
  pools: () => `${AT}/storage/pools`,
  transfers: () => `${AT}/storage/transfers`,
  agents: () => `${AT}/storage/agents`,
  "folder at home": () => `${AT}/storage/new?with=home-agent`,
  policies: () => `${AT}/storage/policies`,
  policy: (m) => `${AT}/storage/policies/${m.policy?.id ?? "new"}`,
  apps: () => `${AT}/apps`,
  "shared link": (m) => `${CONSOLE}/share#${m.link.key}`,
  "shared link, password": (m) => `${CONSOLE}/share#${m.locked.key}`,
  "shared link, gone": () => `${CONSOLE}/share#${"A".repeat(43)}`,
  invitation: (m) => `${CONSOLE}/join#${ORG}.${m.token}`,
};
const LOOKS = { "wide and light": { viewport: DESKTOP, theme: "light" }, "a dark phone": { viewport: PHONE, theme: "dark" } };

for (const [look, how] of Object.entries(LOOKS)) {
  test(`every page, ${look}`, async () => {
    const found = {};
    // Four windows share the pages.
    const queue = Object.entries(PAGES);
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const page = await open(browser, how);
        for (let next = queue.shift(); next; next = queue.shift()) {
          await page.goto("about:blank");
          await page.goto(next[1](made));
          await page.locator("h1, [role=dialog] h2").first().waitFor();
          await settle(page);
          if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${next[0].replace(/\W+/g, "-")}-${look === "wide and light" ? "desktop-light" : "phone-dark"}.png`, fullPage: true });
          const wrong = await faults(page);
          const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (wide > 0) wrong.push(`${wide}px wider than the window`);
          if (page.problems.length) wrong.push(...page.problems.splice(0));
          if (wrong.length) found[next[0]] = wrong;
        }
      }),
    );
    assert.deepEqual(found, {});
  });

  test(`every dialog, ${look}`, async () => {
    const found = {};
    const page = await open(browser, how);
    const check = async (name) => {
      await page.getByRole("dialog").last().waitFor();
      await settle(page);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/d-${name.replace(/\W+/g, "-")}-${look === "wide and light" ? "desktop-light" : "phone-dark"}.png` });
      const wrong = await faults(page);
      if (wrong.length) found[name] = wrong;
      // Closed by Escape, and the focus is somewhere on the page again.
      await page.keyboard.press("Escape");
    };
    await page.goto(`${AT}/albums`);
    await page.getByRole("button", { name: "New album" }).first().click();
    await check("new album");
    await page.goto(`${AT}/albums/${made.album.id}`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await check("share an album");
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await page.getByRole("button", { name: "Make a link" }).click();
    await check("make a link");
    await page.goto(`${AT}/sharing`);
    await page.getByRole("button", { name: /^Change/ }).first().click();
    await check("change a link");
    await page.goto(`${AT}/people`);
    await page.getByRole("button", { name: "Invite" }).click();
    await check("invite");
    await page.getByRole("button", { name: /^Remove/ }).first().click();
    await check("remove somebody");
    await page.goto(`${AT}/photos?photo=${made.ids[1]}`);
    const view = page.getByRole("dialog").first();
    await view.getByRole("button", { name: "Show details" }).click();
    await settle(page);
    const wrong = await faults(page);
    if (wrong.length) found.details = wrong;
    await view.getByRole("button", { name: "Edit date and details" }).click();
    await check("edit a photo");
    await view.getByRole("button", { name: "Add tags" }).click();
    await check("tags");
    await page.goto(`${AT}/photos`);
    await page.getByRole("button", { name: "Choose", exact: true }).click();
    await page.locator("[data-photo^=ast_]").first().click();
    await settle(page);
    const choosing = await faults(page);
    if (choosing.length) found.choosing = choosing;
    await page.getByRole("region", { name: "Chosen photos" }).getByRole("button", { name: "Add to album" }).click();
    await check("add to an album");
    assert.deepEqual(found, {});
  });
}

/** Goes through a page with the Tab key and says where the focus could not be seen. */
const unseen = async (page) => {
  const found = new Set();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      // A field in a label or a card may show the focus around itself; look two up.
      const marked = (e) => {
        if (!e) return false;
        const c = getComputedStyle(e);
        return (c.outlineStyle !== "none" && parseFloat(c.outlineWidth) > 0) || /(?:^|,)\s*(?:rgba?\([^)]*\)|oklab\([^)]*\)|hsla?\([^)]*\)) 0px 0px 0px [1-9]/.test(c.boxShadow);
      };
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return `nothing to see: ${el.outerHTML.slice(0, 120)}`;
      return marked(el) || marked(el.parentElement) || marked(el.parentElement?.parentElement) || [...el.children].some(marked) ? null : `no ring: ${el.outerHTML.slice(0, 120)}`;
    });
    if (at) found.add(at);
  }
  return [...found];
};

test("every page at 320 px, and with the Tab key", async () => {
  const found = {};
  const queue = Object.entries(PAGES);
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      const page = await open(browser, { viewport: { width: 320, height: 640 }, isMobile: false, hasTouch: false });
      for (let next = queue.shift(); next; next = queue.shift()) {
        await page.goto("about:blank");
        await page.goto(next[1](made));
        await page.locator("h1, [role=dialog] h2").first().waitFor();
        await settle(page);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        const wrong = await unseen(page);
        if (wide > 0) wrong.push(`${wide}px wider than the window`);
        if (wrong.length) found[next[0]] = wrong;
      }
    }),
  );
  assert.deepEqual(found, {});
});
