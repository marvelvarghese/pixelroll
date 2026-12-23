#!/usr/bin/env node
// Runs Immich's own e2e API suite against a virtual server on this machine.
//
//   node e2e/run.mjs <immich checkout> [spec,spec,…]
//
// The checkout is Immich at the pinned tag (packages/contracts/immich/PINNED.md);
// nothing is copied from it into this repository.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { boot } from "./boot.mjs";

const here = import.meta.dirname;
const port = process.env.PORT ?? "2285";
const out = path.join(here, "../.out", port);
const [checkout, only] = process.argv.slice(2);
if (!checkout) {
  console.error("usage: run.mjs <immich checkout> [spec,spec,…]");
  process.exit(2);
}
const all = fs.readdirSync(path.join(checkout, "e2e/src/specs/server/api")).map((f) => f.replace(".e2e-spec.ts", ""));
const specs = only ? only.split(",") : all;
fs.mkdirSync(out, { recursive: true });
const assets = path.join(checkout, "e2e/test-assets");
if (!fs.existsSync(path.join(assets, "albums"))) {
  console.error(`The suite's photos are missing: git -C ${checkout} submodule update --init --depth 1 e2e/test-assets`);
  process.exit(2);
}

const { url, stop } = await boot(port);
const report = path.join(out, "vitest.json");
fs.rmSync(report, { force: true });
let code = 1;
try {
  const vitest = path.join(here, "../node_modules/vitest/vitest.mjs");
  await new Promise((done) =>
    spawn(process.execPath, [vitest, "run", "--config", path.join(here, "vitest.config.mjs")], {
      stdio: ["ignore", process.env.VERBOSE ? "inherit" : "ignore", "inherit"],
      env: { ...process.env, IMMICH_CHECKOUT: path.resolve(checkout), IMMICH_E2E_URL: url, PLAYWRIGHT_BASE_URL: url, IMMICH_E2E_SPECS: specs.join(","), IMMICH_E2E_REPORT: report },
    }).on("exit", done),
  );
  const { testResults } = JSON.parse(fs.readFileSync(report, "utf8"));
  for (const f of testResults) {
    const n = (s) => f.assertionResults.filter((a) => a.status === s).length;
    console.log(`${path.basename(f.name, ".e2e-spec.ts").padEnd(18)} ${n("passed")} passed, ${n("failed")} failed, ${n("skipped") + n("pending")} skipped${f.message ? `  ! ${f.message.split("\n")[0].slice(0, 200)}` : ""}`);
    if (process.env.FAILURES) for (const a of f.assertionResults.filter((x) => x.status === "failed")) console.log(`   ✕ ${a.fullName}\n     ${(a.failureMessages[0] ?? "").split("\n")[0].slice(0, 300)}`);
  }
  code = 0;
} finally {
  stop();
}
process.exit(code);
