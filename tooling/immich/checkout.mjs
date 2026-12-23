#!/usr/bin/env node
// Fetches Immich at the pinned commit (pin.json), and nothing of its history,
// with the photos its e2e suite uses (about 370 MB).
//
//   node tooling/immich/checkout.mjs <dir> [tag or commit]
//
// Another release than the pinned one is for trying it (the upgrade playbook).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [dir, other] = process.argv.slice(2);
if (!dir) {
  console.error("usage: checkout.mjs <dir> [tag or commit]");
  process.exit(2);
}
const pin = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "pin.json"), "utf8"));
const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "inherit", "inherit"] });
if (!fs.existsSync(path.join(dir, ".git"))) {
  fs.mkdirSync(dir, { recursive: true });
  git("init", "-q");
  git("remote", "add", "origin", pin.repository);
}
git("fetch", "-q", "--depth", "1", "origin", other ?? pin.commit);
git("checkout", "-q", "--detach", "FETCH_HEAD");
git("submodule", "update", "-q", "--init", "--depth", "1", "e2e/test-assets");
const at = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (!other && at !== pin.commit) throw new Error(`checked out ${at}, not ${pin.commit}`);
console.log(`Immich ${other ?? pin.tag} (${at}) in ${dir}`);
