#!/usr/bin/env node
// Immich's whole e2e API suite, and what is expected of it (PXK-11).
//
//   node e2e/suite.mjs <immich checkout> [--jobs 3] [--report <dir>]
//
// Every test upstream has at the pinned tag is counted, and is one of:
//   pass
//   expected fail   it fails, and expected.json says why it should
//   fail            it fails or did not run, and nothing says why: exit 1
//   not expected    it passes, and expected.json says it fails: exit 1, so that
//                   the list only ever gets shorter
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { judge, summary } from "./judge.mjs";

const here = import.meta.dirname;
const args = process.argv.slice(2);
const option = (name, otherwise) => (args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : otherwise);
const jobs = Number(option("--jobs", "3"));
const dir = path.resolve(option("--report", path.join(here, "../.out/report")));
const [checkout] = args;
if (!checkout) {
  console.error("usage: suite.mjs <immich checkout> [--jobs 3] [--report <dir>]");
  process.exit(2);
}
const expected = JSON.parse(fs.readFileSync(path.join(here, "expected.json"), "utf8"));
const specs = fs.readdirSync(path.join(checkout, "e2e/src/specs/server/api")).map((f) => f.replace(".e2e-spec.ts", ""));
// The long ones first; and one file expects the address Immich's own suite uses.
const long = ["asset", "search", "shared-link"];
const queue = [...long.filter((s) => specs.includes(s)), ...specs.filter((s) => !long.includes(s))];
const portOf = (spec) => (spec === "shared-link" ? 2285 : 2400 + specs.indexOf(spec));

const results = {};
async function work() {
  for (let spec = queue.shift(); spec; spec = queue.shift()) {
    const port = portOf(spec);
    const file = path.join(here, "../.out", String(port), "vitest.json");
    fs.rmSync(file, { force: true });
    const began = Date.now();
    await new Promise((done) => spawn(process.execPath, [path.join(here, "run.mjs"), checkout, spec], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PORT: String(port) } }).on("exit", done));
    const tests = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).testResults.flatMap((f) => f.assertionResults) : [];
    // Many tests of one name are told apart by their place.
    const seen = {};
    results[spec] = tests.map((t) => {
      const name = [...t.ancestorTitles, t.title].join(" › ");
      const n = (seen[name] = (seen[name] ?? 0) + 1);
      return { name: n > 1 ? `${name} (${n})` : name, passed: t.status === "passed", said: (t.failureMessages?.[0] ?? (t.status === "passed" ? "" : "did not run")).split("\n")[0].slice(0, 300) };
    });
    console.log(`${spec.padEnd(18)} ${results[spec].filter((t) => t.passed).length} of ${results[spec].length} pass  (${Math.round((Date.now() - began) / 1000)} s)`);
  }
}
await Promise.all(Array.from({ length: jobs }, work));

const report = judge(specs, results, expected);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "immich-e2e.json"), `${JSON.stringify(report, null, 2)}\n`);
const text = summary(report);
fs.writeFileSync(path.join(dir, "immich-e2e.md"), text);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
for (const t of report.tests.filter((x) => x.is === "fail" || x.is === "not expected")) console.log(`${t.is.toUpperCase()}: ${t.spec}: ${t.name}\n   ${t.said || t.why || ""}`);
const n = report.counts;
console.log(`\n${n.pass} pass, ${n["expected fail"]} expected to fail, ${n.fail} fail, ${n["not expected"]} pass that were expected to fail`);
process.exit(n.fail || n["not expected"] || report.unknown.length ? 1 : 0);
