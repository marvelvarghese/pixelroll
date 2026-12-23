// Bundles src/live/console-stack.ts, whose aliases are the tsconfig's, and runs it.
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
// The CLI's own bundler: one more dependent would rewrite half the lockfile.
const { build } = createRequire(here("../../packages/cli/package.json"))("esbuild");
const only = process.argv[2] === "--build";
// Several run at once in the browser tests: each reads a file no other is writing.
const out = here(only ? "./dist/console-stack.mjs" : `./dist/console-stack.${process.pid}.mjs`);
await build({ entryPoints: [here("./src/live/console-stack.ts")], outfile: out, bundle: true, platform: "node", format: "esm", target: "node22", tsconfig: here("./tsconfig.json"), logLevel: "error", banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
if (!only) {
  // It is read by then, and this program is ended from outside.
  setTimeout(() => rmSync(out, { force: true }), 3000);
  await import(out);
}
