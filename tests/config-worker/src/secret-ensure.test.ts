/**
 * tooling/deploy/secret-ensure.mjs makes a Worker's encryption key at its first
 * deploy. A second one would make all that is stored unreadable, so it must not
 * be made because a question to Cloudflare failed. `pnpm exec wrangler` is
 * played by a script here.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TOOL = path.join(ROOT, "tooling", "deploy", "secret-ensure.mjs");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

interface Answer {
  status: number;
  out?: string;
  err?: string;
}

/** Runs the tool; answers its exit, what it printed, and the keys that were stored. */
function run(list: Answer, put: Answer = { status: 0 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "secret-ensure-"));
  dirs.push(dir);
  const log = path.join(dir, "puts");
  fs.writeFileSync(
    path.join(dir, "pnpm"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const a = args[3] === "list" ? ${JSON.stringify(list)} : ${JSON.stringify(put)};
if (args[3] === "put") fs.appendFileSync(${JSON.stringify(log)}, [args[4], args[args.indexOf("--env") + 1], fs.readFileSync(0, "utf8")].join(" ") + "\\n");
process.stdout.write(a.out ?? "");
process.stderr.write(a.err ?? "");
process.exitCode = a.status;
`,
    { mode: 0o755 },
  );
  const r = spawnSync(process.execPath, [TOOL, "SOME_KEY"], { encoding: "utf8", env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
  const puts = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  return { status: r.status, said: `${r.stdout}${r.stderr}`, puts };
}

const listed = (...names: string[]): Answer => ({ status: 0, out: JSON.stringify(names.map((name) => ({ name, type: "secret_text" })), null, 2) });

test("a key that exists stays", () => {
  expect(run(listed("OTHER", "SOME_KEY"))).toMatchObject({ status: 0, puts: [] });
});

test.each([
  ["its Worker has none", listed("OTHER", "SOME_KEY_OLD")],
  ["its Worker has no secrets", listed()],
  ["there is no Worker yet", { status: 1, err: '✘ [ERROR] Worker "x-worker-stage" (env: stage) not found.\n' }],
])("one is made for each environment when %s, and is not printed", (_when, list) => {
  const r = run(list);
  expect(r.status).toBe(0);
  expect(r.puts.map((p) => p.split(" ").slice(0, 2))).toEqual([["SOME_KEY", "stage"], ["SOME_KEY", "prod"]]);
  const keys = r.puts.map((p) => p.split(" ")[2]!);
  for (const k of keys) {
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(r.said).not.toContain(k);
  }
  expect(keys[0]).not.toBe(keys[1]);
});

test.each([
  ["the API is down", { status: 1, err: "✘ [ERROR] A request to the Cloudflare API failed. Service unavailable [code: 7010]\n" }],
  ["the token is refused", { status: 1, err: "✘ [ERROR] Authentication error [code: 10000]\n" }],
  ["wrangler is not there", { status: 254, err: 'ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL  Command "wrangler" not found\n' }],
  ["the answer is empty", { status: 0, out: "" }],
  ["the answer is no list", { status: 0, out: "[oops]" }],
])("none is made, and the deploy stops, when %s", (_when, list) => {
  const r = run(list);
  expect(r.status).toBe(1);
  expect(r.puts).toEqual([]);
});

test("the deploy stops when the key cannot be stored", () => {
  expect(run(listed(), { status: 1, err: "no" })).toMatchObject({ status: 1, puts: [expect.stringMatching(/^SOME_KEY stage /)] });
});

test("no Worker makes a key in another way", () => {
  const apps = path.join(ROOT, "apps");
  const own = fs.readdirSync(apps).filter((a) => {
    const f = path.join(apps, a, "component.yaml");
    return fs.existsSync(f) && /wrangler secret (list|put)/.test(fs.readFileSync(f, "utf8"));
  });
  expect(own).toEqual([]);
});
