// Pictures of pages, to look at: node shoot.mjs <folder> <name=path>…
// WHO=usr_viewer (or nobody), ONLY=desktop-light to narrow it down.
import { AT, DESKTOP, PHONE, chromium, open, settle } from "./lib.mjs";

const [folder, ...pages] = process.argv.slice(2);
const looks = [["desktop-light", DESKTOP, "light"], ["phone-dark", PHONE, "dark"], ["desktop-dark", DESKTOP, "dark"], ["phone-light", PHONE, "light"]].filter(([n]) => !process.env.ONLY || process.env.ONLY.split(",").includes(n));
const browser = await chromium.launch();
await Promise.all(
  looks.map(async ([look, viewport, theme]) => {
    const page = await open(browser, { viewport, theme, ...(process.env.WHO ? { who: process.env.WHO === "nobody" ? null : process.env.WHO } : {}) });
    for (const p of pages) {
      const at = p.indexOf("=");
      await page.goto(p.slice(at + 1).startsWith("http") ? p.slice(at + 1) : AT + p.slice(at + 1));
      await settle(page);
      await page.screenshot({ path: `${folder}/${p.slice(0, at)}-${look}.png`, fullPage: !process.env.FOLD });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 0) console.log(`${p.slice(0, at)} ${look}: ${wide}px too wide`);
      for (const x of new Set(page.problems.splice(0).map((m) => m.slice(0, 160)))) console.log(`${p.slice(0, at)} ${look}: ${x}`);
    }
  }),
);
await browser.close();
