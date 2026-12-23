// The landing page and coming in (PXD-3 to PXD-6): somebody without an account
// reads, signs up, and gets to their first photo.
//   SCENE=demo PHOTOS=6
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { CONSOLE, DESKTOP, PHONE, chromium, faults, open, settle } from "./lib.mjs";

const sharp = createRequire(createRequire(createRequire(new URL("../../../apps/web-console-next/package.json", import.meta.url)).resolve("wrangler/package.json")).resolve("miniflare"))("sharp");
let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

const signUp = async (page, email) => {
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByRole("heading", { name: "Enter the code we sent you" }).waitFor();
  await page.getByLabel("Code from the email").fill("123456");
  await page.getByRole("button", { name: "Sign in" }).click();
};

test("a visitor reads the landing page without script, and every link on it leads somewhere", async () => {
  const page = await open(browser, { who: null, javaScriptEnabled: false });
  const answer = await page.goto(CONSOLE);
  assert.equal(answer.status(), 200);
  await page.getByRole("heading", { level: 1, name: "All your photos, on storage that is yours" }).waitFor();
  for (const text of ["See where every photo is", "For you, or the whole family", "Bring the storage you have"]) assert.ok(await page.getByRole("heading", { name: text }).isVisible());
  assert.ok(await page.getByText("Cloudflare R2", { exact: true }).isVisible());
  // Until their sign-in works here.
  for (const later of ["Google Drive", "Dropbox", "OneDrive", "Box", "pCloud"]) assert.equal(await page.getByText(later, { exact: true }).count(), 0, later);
  for (const href of await page.locator("a[href^='#']").evaluateAll((all) => all.map((a) => a.getAttribute("href")))) assert.equal(await page.locator(href).count(), 1, href);
  await page.getByRole("link", { name: "Create an account" }).first().click();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, "/login?new");
});

test("it says nothing it may not, and asks nobody else for anything", async () => {
  const page = await open(browser, { who: null });
  const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await page.goto(CONSOLE);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await settle(page);
  assert.deepEqual(asked.filter((u) => !u.startsWith(CONSOLE) && !u.startsWith("data:")), []);
  const words = await page.locator("body").innerText();
  assert.doesNotMatch(words, /encrypt|smart search|home agent|\$|€|customers|trusted by|never lose|certified/i);
  assert.match(words, /Not affiliated with or endorsed by Immich/);
  assert.match(words, /Connect two, and every photo is kept in both/);
  assert.ok(await page.getByRole("link", { name: "Source code" }).isVisible());
});

test("it is found, and shows a picture where it is shared; no other page is for search engines", async () => {
  const head = async (path) => (await (await fetch(CONSOLE + path)).text()).split("</head>")[0];
  const home = await head("/");
  for (const want of [/<title>PixelRoll: your photos/, /name="description"/, /rel="canonical"/, /property="og:image"[^>]*preview\.jpg/, /name="twitter:card" content="summary_large_image"/, /name="robots" content="index, follow"/]) assert.match(home, want);
  assert.equal((await fetch(`${CONSOLE}/preview.jpg`)).headers.get("content-type"), "image/jpeg");
  for (const path of ["/login", "/share", "/join", "/orgs/home/home"]) assert.match(await head(path), /name="robots" content="noindex, nofollow"/, path);
});

test("whoever is signed in goes on to their home, and sees nothing of it", async () => {
  const page = await open(browser);
  await page.addInitScript(() => {
    localStorage.setItem("pixelroll.next.last-org", "home");
    // What was painted of the landing page, if anything.
    new PerformanceObserver((l) => l.getEntries().forEach((e) => location.pathname === "/" && sessionStorage.setItem("painted", e.name))).observe({ type: "paint", buffered: true });
  });
  await page.goto(CONSOLE);
  await page.waitForURL(`${CONSOLE}/orgs/home/home`);
  await page.getByRole("heading", { level: 1, name: "Menon family" }).waitFor();
  assert.notEqual(await page.evaluate(() => sessionStorage.getItem("painted")), "first-contentful-paint");
});

test("somebody new signs up, connects storage, and adds their first photo", async () => {
  const page = await open(browser, { who: null });
  await page.goto(`${CONSOLE}/login?new`);
  await page.getByRole("heading", { level: 1, name: "Create your account" }).waitFor();
  await signUp(page, `new${Date.now()}@example.com`);
  await page.getByRole("heading", { name: "Start with storage" }).waitFor();
  // Photos wait for storage, and say so.
  assert.equal(await page.getByRole("button", { name: "Add photos" }).count(), 0);
  assert.equal(await page.getByText("After storage").count(), 2);
  await page.getByRole("link", { name: "Connect storage" }).click();
  await page.getByRole("link", { name: "Google Drive", exact: true }).click();
  await page.getByRole("button", { name: "Sign in to Google Drive" }).click();
  await page.getByRole("button", { name: "Add Google Drive" }).click();
  await page.getByRole("heading", { level: 1, name: "Google Drive", exact: true }).waitFor();
  await page.getByRole("link", { name: "Home" }).first().click();
  await page.getByRole("heading", { name: "Now add photos", exact: true }).waitFor();
  await page.getByRole("heading", { name: /^Storage ?: done$/ }).waitFor();
  const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#277" } }).jpeg().toBuffer();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Add photos" }).click()]);
  await chooser.setFiles({ name: "First.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await page.getByRole("list", { name: "Recent photos" }).getByRole("link").first().waitFor({ timeout: 20_000 });
  assert.equal(await page.locator("[data-testid=lead]").getAttribute("data-kind"), "one_copy");
});

test("the first steps can be skipped, stay skipped, and be shown again", async () => {
  const page = await open(browser, { who: null, viewport: PHONE });
  await page.goto(`${CONSOLE}/login?new`);
  await signUp(page, `skip${Date.now()}@example.com`);
  const choose = page.getByRole("link", { name: "Connect storage" });
  await choose.waitFor();
  await page.getByRole("button", { name: "Skip all" }).click();
  await choose.waitFor({ state: "detached" });
  await page.reload();
  await page.getByRole("button", { name: "Show the steps" }).waitFor();
  assert.equal(await choose.count(), 0);
  await page.getByRole("button", { name: "Show the steps" }).click();
  await choose.waitFor();
});

test("the gallery for developers is not on a deployed console", async () => {
  assert.equal((await fetch(`${CONSOLE}/demo`)).status, 404);
});

test("what is wrong is said at the field, and the way back is open", async () => {
  const page = await open(browser, { who: null });
  await page.goto(`${CONSOLE}/login`);
  const email = page.getByLabel("Email address");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByText("Enter your email address.").waitFor();
  assert.equal(await email.getAttribute("aria-invalid"), "true");
  await email.fill("asha@example");
  await email.press("Enter");
  await page.getByText(/That address is not complete/).waitFor();
  await email.fill("asha@example.com");
  await email.press("Enter");
  await page.getByRole("heading", { name: "Enter the code we sent you" }).waitFor();
  await page.getByRole("button", { name: "Send another code" }).click();
  await page.getByText("We sent another code. Use the newest one.").waitFor();
  await page.route("**/login/complete", (r) => (r.request().method() === "OPTIONS" ? r.continue() : r.fulfill({ status: 401, headers: { "access-control-allow-origin": "*" }, json: { error: { code: "unauthenticated", message: "That code is not right, or it is over.", requestId: "r" } } })));
  await page.getByLabel("Code from the email").fill("000000");
  await page.getByLabel("Code from the email").press("Enter");
  await page.getByText("That code is not right, or it is over.").waitFor();
  await page.getByRole("button", { name: "Use another address" }).click();
  assert.equal(await email.inputValue(), "asha@example.com");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByRole("heading", { level: 1, name: "Create your account" }).waitFor();
});

test("the theme is the system's until somebody chooses", async () => {
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({ colorScheme });
    const page = await context.newPage();
    for (const path of ["/", "/login"]) {
      await page.goto(CONSOLE + path);
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), colorScheme === "dark", path);
    }
    await context.close();
  }
});

test("axe, and nothing wider than the window", async () => {
  const wrong = {};
  for (const [look, how] of Object.entries({ "wide, light": { viewport: DESKTOP }, "wide, dark": { viewport: DESKTOP, theme: "dark" }, "phone, dark": { viewport: PHONE, theme: "dark" }, "320, light": { viewport: { width: 320, height: 640 } } })) {
    const page = await open(browser, { who: null, ...how });
    for (const path of ["/", "/login", "/login?new", "/auth/callback#error=access_denied", "/nowhere"]) {
      await page.goto("about:blank");
      await page.goto(CONSOLE + path);
      await page.getByRole("heading", { level: 1 }).waitFor();
      await settle(page);
      const found = await faults(page);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 0) found.push(`${over}px too wide`);
      found.push(...page.problems.splice(0).filter((p) => !/404/.test(p)));
      if (found.length) wrong[`${path}, ${look}`] = found;
    }
    await page.context().close();
  }
  assert.deepEqual(wrong, {});
});
