
import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig } from "vitest/config";

// Immich's own e2e API suite, as it is in the checkout: nothing in it is
// changed. What it imports is found here, and what reaches for Immich's
// Postgres, websocket or Docker is stood in for (shims/).
const up = process.env.IMMICH_CHECKOUT;
const here = import.meta.dirname;
const require = createRequire(import.meta.url);
const shim = (f) => path.join(here, "shims", f);
const sdk = path.join(up, "packages/sdk/src");

export default defineConfig({
  root: path.join(up, "e2e"),
  cacheDir: path.join(here, "../.out/vite"),
  server: { fs: { strict: false } },
  test: {
    include: (process.env.IMMICH_E2E_SPECS ?? "").split(",").map((s) => `src/specs/server/api/${s}.e2e-spec.ts`),
    testTimeout: 15_000,
    hookTimeout: 30_000,
    pool: "threads",
    poolOptions: { threads: { singleThread: true } },
    fileParallelism: false,
    isolate: false,
    // What broke in a setup step is only in the second.
    reporters: [["json", { outputFile: process.env.IMMICH_E2E_REPORT }], ...(process.env.VERBOSE ? ["default"] : [])],
    silent: true,
  },
  resolve: {
    alias: [
      { find: /^src\/(.*)\.js$/, replacement: `${path.join(up, "e2e/src")}/$1.ts` },
      { find: /^\.\.\/playwright\.config$/, replacement: path.join(up, "e2e/playwright.config.ts") },
      { find: "@immich/sdk", replacement: path.join(sdk, "index.ts") },
      { find: /^pg$/, replacement: shim("pg.mjs") },
      { find: /^socket\.io-client$/, replacement: shim("socket.mjs") },
      ...["@playwright/test", "dotenv", "exiftool-vendored", "utimes", "@immich/e2e-auth-server", "@immich/cli"].map((find) => ({ find, replacement: shim("none.mjs") })),
      ...["supertest", "luxon", "pngjs", "@oazapfts/runtime", "@oazapfts/runtime/query"].map((find) => ({ find: new RegExp(`^${find}$`), replacement: require.resolve(find) })),
      { find: /^vitest$/, replacement: path.join(path.dirname(require.resolve("vitest/package.json")), "dist/index.js") },
    ],
  },
});
