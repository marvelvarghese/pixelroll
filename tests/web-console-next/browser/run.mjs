// Runs the browser suites, each with a stack and a console of its own, a few
// at a time, on the production build:
//
//   pnpm --filter @saas/web-console-next build      once, and after a change
//   node tests/web-console-next/browser/run.mjs [suite…]
//
// AT_ONCE=2 for a smaller machine.
import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
/** What each starts from. */
const SUITES = {
  site: { PHOTOS: "6" },
  home: { PHOTOS: "24" },
  menu: { PHOTOS: "12", SOLO_MODE: "false" },
  settings: { PHOTOS: "3" },
  storage: { PHOTOS: "6" },
  libraries: { LOCKS: "b2", PHOTOS: "6" },
  photos: { PHOTOS: "40" },
  wall: { PHOTOS: "60" },
  viewer: { PHOTOS: "40" },
  editor: { PHOTOS: "12" },
  sharing: { PHOTOS: "20", SOLO_MODE: "false" },
  people: { PHOTOS: "6" },
  uploads: { PHOTOS: "6" },
  encryption: { ENCRYPTED_LIBRARIES: "true", PHOTOS: "6" },
  immich: { ENCRYPTED_LIBRARIES: "true", PHOTOS: "6" },
  import: { PHOTOS: "3" },
  agents: { PHOTOS: "12" },
  states: { PHOTOS: "12" },
  tidy: { PHOTOS: "24" },
  a11y: { PHOTOS: "12" },
};
const asked = process.argv.slice(2);
const queue = Object.keys(SUITES).filter((s) => asked.length === 0 || asked.includes(s));
const logs = join(tmpdir(), "pixelroll-browser");
mkdirSync(logs, { recursive: true });

const until = async (url) => {
  for (let i = 0; i < 240; i++) {
    if (await fetch(url).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} does not answer; see ${logs}`);
};
const start = (name, cwd, args, env) => {
  const out = openSync(join(logs, `${name}.log`), "w");
  return spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", out, out] });
};

let failed = 0;
async function suite(name, n) {
  const [api, web] = [8800 + n, 3100 + n];
  const at = { API_URL: `http://localhost:${api}`, CONSOLE_URL: `http://localhost:${web}` };
  const stack = start(`${name}-stack`, join(ROOT, "tests/photos-worker"), ["console-stack.mjs"], { SCENE: "demo", ...SUITES[name], PORT: String(api), CONSOLE_URL: at.CONSOLE_URL });
  const site = start(`${name}-console`, join(ROOT, "apps/web-console-next"), ["node_modules/next/dist/bin/next", "start", "-p", String(web)], { CONSOLE_API_URL: at.API_URL, CONSOLE_DEPLOY_ENV: "stage", NEXT_TELEMETRY_DISABLED: "1" });
  try {
    await Promise.all([until(`${at.API_URL}/__test/state`), until(at.CONSOLE_URL)]);
    const began = Date.now();
    let text = "";
    const code = await new Promise((done) => {
      // Without it a browser saves a file whose name is not plain ASCII as "download".
      const run = spawn(process.execPath, [join(HERE, `${name}.test.mjs`)], { env: { LC_ALL: "C.UTF-8", ...process.env, ...at } });
      for (const s of [run.stdout, run.stderr]) s.on("data", (d) => (text += d));
      run.on("close", done);
    });
    const count = (what) => /\d+/.exec(new RegExp(`^# ${what} (\\d+)`, "m").exec(text)?.[0] ?? "0")[0];
    console.log(`${code === 0 ? "ok  " : "FAIL"} ${name}: ${count("pass")} passed, ${count("fail")} failed, ${Math.round((Date.now() - began) / 1000)} s`);
    if (code !== 0) {
      failed++;
      console.log(text);
    }
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  } finally {
    stack.kill();
    site.kill();
  }
}
await Promise.all(Array.from({ length: Number(process.env.AT_ONCE ?? 3) }, async (_, n) => { for (let s = queue.shift(); s; s = queue.shift()) await suite(s, n); }));
process.exit(failed ? 1 : 0);
