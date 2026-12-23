// Starts a virtual Immich server on this machine (server.ts), built from the
// workers' own source.
import { build } from "esbuild";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const root = path.resolve(here, "../../..");

/** Answers its address, and how to stop it. */
export async function boot(port) {
  const out = path.join(here, "../.out", String(port));
  // Not in `out`: the tests' SQLite finds the migrations from where it is.
  const bundle = path.join(here, `../.out/server-${port}.mjs`);
  fs.mkdirSync(out, { recursive: true });
  const src = (p) => path.join(root, p);
  await build({
    entryPoints: [path.join(here, "server.ts")],
    outfile: bundle,
    bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "error",
    banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
    plugins: [{
      name: "workers",
      setup(b) {
        const to = (filter, dir) => b.onResolve({ filter }, (a) => b.resolve(`./${a.path.replace(filter, "")}`, { resolveDir: src(dir), kind: a.kind }));
        to(/^@photos-worker\//, "apps/photos-worker/src");
        to(/^@storage-hub-worker\//, "apps/storage-hub-worker/src");
        to(/^@immich-gateway-worker\//, "apps/immich-gateway-worker/src");
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: src("tests/photos-worker/src/stubs/cloudflare-workers.ts") }));
        b.onResolve({ filter: /^@saas\// }, (a) => {
          const [, pkg, sub] = /^@saas\/([^/]+)(?:\/(.+))?$/.exec(a.path);
          return b.resolve(`./${pkg === "db" ? sub : (sub ?? "index")}`, { resolveDir: src(`packages/${pkg}/src`), kind: a.kind });
        });
      },
    }],
  });
  const url = `http://127.0.0.1:${port}`;
  const log = fs.openSync(path.join(out, "server.log"), "w");
  const server = spawn(process.execPath, ["--no-warnings", bundle], { stdio: ["ignore", log, log], env: { ...process.env, PORT: String(port) } });
  for (let i = 0; ; i++) {
    if (await fetch(`${url}/api/server/ping`).then((r) => r.ok, () => false)) return { url, stop: () => server.kill() };
    if (i > 100 || server.exitCode !== null) {
      server.kill();
      throw new Error(`the local server did not start; see ${path.join(out, "server.log")}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
