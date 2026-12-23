#!/usr/bin/env node
// Makes a Worker's encryption key at its first deploy, and never again
// (zero-dependency).
//
// What is encrypted with such a key can be read with that key only, so a new
// one in place of one that exists loses all of it. A key is therefore made only
// when Cloudflare has answered that there is none: its list of the Worker's
// secrets is without it, or the Worker does not exist yet. When the question
// itself fails (the API is down, the token is refused, the answer is not a
// list), nothing is known, nothing is made, and the deploy stops here. The
// Worker that is live stays as it is, and the lane can be run again.
//
//   node ../../tooling/deploy/secret-ensure.mjs STORAGE_CREDENTIALS_KEY
//   node ../../tooling/deploy/secret-ensure.mjs KEY --envs stage --config wrangler.jsonc
//
// It runs in the Worker's directory, where its wrangler is. A key is 32 random
// bytes in hex; it goes to wrangler's standard input and is never printed.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const NAME = process.argv[2] ?? "";
const CONFIG = arg("--config", "wrangler.jsonc");
const ENVS = arg("--envs", "stage,prod").split(",");
/** What wrangler says of a Worker that is not there: its own words, or the API's code. */
const NO_WORKER = /Worker "[^"]*"(?: \(env: [^)]*\))? not found|\[code: 10007\]/;

const wrangler = (args, input) =>
  spawnSync("pnpm", ["exec", "wrangler", ...args], { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] });

function stop(why, r) {
  console.error(`${why}\n${`${r.stderr ?? ""}${r.stdout ?? ""}${r.error ?? ""}`.trim().slice(-2000)}`);
  process.exit(1);
}

/** The names in wrangler's answer; null when it is not the list it should be. */
function names(out) {
  const from = out.indexOf("[");
  if (from < 0) return null;
  try {
    const all = JSON.parse(out.slice(from, out.lastIndexOf("]") + 1));
    return all.every((s) => typeof s?.name === "string") ? all.map((s) => s.name) : null;
  } catch {
    return null;
  }
}

if (!/^[A-Z][A-Z0-9_]*$/.test(NAME)) {
  console.error("usage: secret-ensure.mjs <NAME> [--envs stage,prod] [--config wrangler.jsonc]");
  process.exit(2);
}

for (const env of ENVS) {
  const list = wrangler(["secret", "list", "--format", "json", "--config", CONFIG, "--env", env]);
  let has = [];
  if (list.status !== 0) {
    if (!NO_WORKER.test(`${list.stderr}${list.stdout}`)) stop(`Could not ask whether ${NAME} exists for env ${env}, so none was made.`, list);
  } else {
    has = names(list.stdout);
    if (!has) stop(`The list of secrets for env ${env} could not be read, so no ${NAME} was made.`, list);
  }
  if (has.includes(NAME)) {
    console.log(`${NAME} already present for env ${env}`);
    continue;
  }
  console.log(`Provisioning ${NAME} for env ${env}`);
  const put = wrangler(["secret", "put", NAME, "--config", CONFIG, "--env", env], randomBytes(32).toString("hex"));
  if (put.status !== 0) stop(`${NAME} could not be stored for env ${env}.`, put);
}
