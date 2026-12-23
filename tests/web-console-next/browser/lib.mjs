// What the browser checks share: a page signed in as somebody, against the
// local stack (tests/photos-worker/console-stack.mjs) and a local console.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");
export const CONSOLE = process.env.CONSOLE_URL ?? "http://localhost:3001";
export const API = process.env.API_URL ?? "http://localhost:8790";
export const AT = `${CONSOLE}/orgs/home`;

export const DESKTOP = { width: 1280, height: 860 };
export const PHONE = { width: 390, height: 844 };

export const act = async (name, params = {}) => (await fetch(`${API}/__test/${name}?${new URLSearchParams(params)}`)).json();

/** A window of somebody's: `usr_owner`, `usr_admin` or `usr_viewer`; null for a visitor. */
export async function open(browser, { who = "usr_owner", viewport = DESKTOP, theme = "light", ...more } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce", isMobile: viewport.width < 600, hasTouch: viewport.width < 600, ...more });
  await context.addInitScript(([token, look]) => {
    if (token) localStorage.setItem("pixelroll.next.token", token);
    localStorage.setItem("theme", look);
  }, [who, theme]);
  // Google's page: this person says yes.
  await context.route("https://accounts.google.com/**", (route) => {
    const u = new URL(route.request().url());
    return route.fulfill({ status: 302, headers: { location: `${u.searchParams.get("redirect_uri")}?code=ok&state=${u.searchParams.get("state")}` } });
  });
  context.setDefaultTimeout(12_000);
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (e) => page.problems.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && page.problems.push(m.text()));
  return page;
}

/** Until the page has what it asked for. */
export const settle = async (page) => {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(150);
};
