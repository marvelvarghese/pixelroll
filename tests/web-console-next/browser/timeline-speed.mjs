// How a timeline of 50,000 photos scrolls, measured:
//   SCENE=large PHOTOS=50000 node tests/photos-worker/console-stack.mjs
//   node timeline-speed.mjs [slow-down of the processor, 4 by default]
// A production build of the console says more than `next dev`, which is slower.
import { AT, DESKTOP, PHONE, chromium, open } from "./lib.mjs";

const slower = Number(process.argv[2] ?? 4);
const browser = await chromium.launch();
for (const [name, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
  const page = await open(browser, { viewport });
  const cdp = await page.context().newCDPSession(page);
  let asked = 0;
  let pictures = 0;
  page.on("request", (r) => r.method() === "GET" && (/timeline\/buckets\/\d/.test(r.url()) ? asked++ : /\/thumbnail$/.test(r.url()) && pictures++));
  const start = Date.now();
  await page.goto(`${AT}/photos`);
  await page.locator("[data-photo] img").first().waitFor();
  const first = Date.now() - start;
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: slower });
  const run = (pixels, frames) =>
    page.evaluate(
      async ([px, n]) => {
        const times = [];
        let long = 0;
        const watch = new PerformanceObserver((l) => (long += l.getEntries().length));
        watch.observe({ type: "longtask" });
        let last = performance.now();
        for (let i = 0; i < n; i++) {
          window.scrollBy(0, px);
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          times.push(now - last);
          last = now;
        }
        watch.disconnect();
        times.sort((a, b) => a - b);
        return { median: times[Math.floor(n / 2)].toFixed(1), p95: times[Math.floor(n * 0.95)].toFixed(1), worst: times.at(-1).toFixed(1), over50ms: long, tiles: document.querySelectorAll("[data-photo]").length };
      },
      [pixels, frames],
    );
  const reading = await run(40, 300);
  const flinging = await run(900, 300);
  asked = pictures = 0;
  const from = Date.now();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight * 0.6));
  await page.waitForFunction(() => {
    const seen = [...document.querySelectorAll("[data-photo]")].filter((t) => t.getBoundingClientRect().bottom > 110 && t.getBoundingClientRect().top < innerHeight);
    return seen.length > 0 && seen.every((t) => t.querySelector("img"));
  });
  const heap = await page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1e6));
  console.log(name, JSON.stringify({ height: await page.evaluate(() => document.documentElement.scrollHeight), firstPhotoMs: first, slower, reading, flinging, jump: { ms: Date.now() - from, pages: asked, pictures }, heapMB: heap, problems: page.problems }));
  await page.context().close();
}
await browser.close();
