#!/usr/bin/env node
// Writes again what this repository keeps of Immich's API description, from a
// checkout at the pinned tag: the schemas and required fields of what the
// gateway answers, and the operations the app calls. Which schemas are kept is
// what the files name now; what they refer to comes along.
//
//   node tooling/immich/contracts.mjs <checkout> [--check]
//
// `--check` writes nothing and fails when a file is not what would be written.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [from, flag] = process.argv.slice(2);
if (!from) {
  console.error("usage: contracts.mjs <immich checkout> [--check]");
  process.exit(2);
}
const root = path.resolve(import.meta.dirname, "../..");
const { tag } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "pin.json"), "utf8"));
const commit = execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const spec = JSON.parse(fs.readFileSync(path.join(from, "open-api/immich-openapi-specs.json"), "utf8"));
const schemas = spec.components.schemas;

const problems = [];
function put(file, make) {
  const at = path.join(root, file);
  const was = fs.readFileSync(at, "utf8");
  const old = JSON.parse(was);
  const $comment = old.$comment.replace(/@ [0-9a-f]{40}/, `@ ${commit}`).replace(/Tag \S+?\. /, `Tag ${tag}. `);
  const text = `${JSON.stringify({ $comment, ...make(old) }, null, 1)}\n`;
  if (text === was) return;
  if (flag === "--check") problems.push(`${file} is not what this checkout gives; run contracts.mjs without --check`);
  else fs.writeFileSync(at, text);
}
const has = (name, file) => name in schemas || (problems.push(`${file}: ${name} is no longer in the API: take it out, and find what answers in its place`), false);

for (const name of ["px4", "pxi"]) {
  const file = `tests/immich-conformance/schemas/immich-${name}.json`;
  put(file, (old) => {
    const keep = new Set(Object.keys(old.schemas).filter((n) => has(n, file)));
    // One file does not repeat what the other has.
    const other = name === "pxi" ? Object.keys(JSON.parse(fs.readFileSync(path.join(root, "tests/immich-conformance/schemas/immich-px4.json"), "utf8")).schemas) : [];
    for (const n of keep) for (const m of JSON.stringify(schemas[n]).matchAll(/#\/components\/schemas\/(\w+)/g)) if (!other.includes(m[1])) keep.add(m[1]);
    return { version: tag, schemas: Object.fromEntries([...keep].sort().map((n) => [n, schemas[n]])) };
  });
}

const FIELDS = "packages/contracts/immich/required-fields.json";
put(FIELDS, ({ $comment: _, ...old }) => Object.fromEntries(Object.keys(old).filter((n) => has(n, FIELDS)).map((n) => [n, [...(schemas[n].required ?? [])].sort()])));

put("packages/contracts/immich/used-endpoints.json", () => {
  const lib = path.join(from, "mobile/lib");
  const calls = new Map();
  for (const f of fs.readdirSync(lib, { recursive: true }).map(String).filter((x) => x.endsWith(".dart")).sort()) for (const m of fs.readFileSync(path.join(lib, f), "utf8").matchAll(/\.(\w+)\s*\(/g)) calls.set(m[1], (calls.get(m[1]) ?? new Set()).add(f));
  const endpoints = [];
  for (const [p, methods] of Object.entries(spec.paths))
    for (const [m, op] of Object.entries(methods)) if (calls.has(op.operationId)) endpoints.push({ tag: op.tags[0], method: m.toUpperCase(), path: p, operationId: op.operationId, deprecated: Boolean(op.deprecated), files: [...calls.get(op.operationId)] });
  const key = (e) => `${e.tag} ${e.path} ${e.method}`;
  return { endpoints: endpoints.sort((a, b) => (key(a) < key(b) ? -1 : 1)) };
});

for (const p of problems) console.error(p);
if (problems.length) process.exit(1);
console.log(`Immich ${tag}: schemas, required fields and used operations ${flag === "--check" ? "are up to date" : "written"}`);
