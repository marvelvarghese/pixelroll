// Bundles src/live/console-stack.ts, whose aliases are the tsconfig's, and runs it.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
// The CLI's own bundler: one more dependent would rewrite half the lockfile.
const { build } = createRequire(here("../../packages/cli/package.json"))("esbuild");
const out = here("./dist/console-stack.mjs");
await build({ entryPoints: [here("./src/live/console-stack.ts")], outfile: out, bundle: true, platform: "node", format: "esm", target: "node22", tsconfig: here("./tsconfig.json"), logLevel: "error", banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
if (process.argv[2] !== "--build") await import(out);
