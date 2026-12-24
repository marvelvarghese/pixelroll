#!/usr/bin/env node
// The licence texts that go with what PixelRoll hands to people (PXO-5): the
// home agent's program and the console's code in the browser. Both contain other
// projects' code, whose licences ask for their text to come along.
//
//   node tooling/attribution/notices.mjs --write [agent|console]   after a dependency changes
//   node tooling/attribution/notices.mjs --check [agent|console]   what tests run
//
// Needs `pnpm install`; for the agent also Go. Fails on a licence that is not in
// ALLOWED: add one only after reading it against AGPL-3.0. What only runs on the
// server (Workers, Next's own server code) is not handed to anyone and not here.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** Licences that may be combined with AGPL-3.0 and ask for no more than their text. */
const ALLOWED = new Set(["MIT", "ISC", "0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause"]);
const LICENCE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");
const tidy = (s) => `${s.replace(/\r/g, "").replace(/[ \t]+$/gm, "").trim()}\n`;

/** Packages that carry no licence text themselves: whose they are, as their package.json and source say. */
const NO_TEXT = {
  "@polar-sh/checkout": "Polar (https://github.com/polarsource/polar)",
  "qrcode-generator": "Copyright (c) 2009 Kazuhiko Arase",
  "react-remove-scroll-bar": "Anton Korzunov (https://github.com/theKashey/react-remove-scroll-bar)",
};
const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

/** Every text once, under the names of all that it belongs to. */
function sections(parts) {
  const by = new Map();
  for (const { name, text } of parts) by.set(text, [...(by.get(text) ?? []), name]);
  return [...by].map(([text, names]) => `${"-".repeat(72)}\n${names.sort().join("\n")}\n\n${text}`).sort().join("\n");
}

// ── the console ───────────────────────────────────────────────────────────────

const APP = path.join(ROOT, "apps/web-console-next");
/** Builds the server's part and is never in a page. */
const SERVER_ONLY = /^@opennextjs\//;
/** Next brings its own copies of these to the browser; of its other dependencies only @swc/helpers is there. */
const IN_NEXT = ["react", "react-dom", "react-server-dom-webpack", "scheduler", "process"];

function installed(name, from) {
  for (let d = from; ; d = path.dirname(d)) {
    const at = path.join(d, "node_modules", name);
    if (fs.existsSync(path.join(at, "package.json"))) return fs.realpathSync(at);
    if (d === path.dirname(d)) throw new Error(`${name} is not installed: run pnpm install`);
  }
}

/** All that the console's own packages depend on: a little more than the bundler keeps. */
export function consolePackages() {
  const found = new Map();
  const add = (name, from, all = true) => {
    const dir = installed(name, from);
    const pkg = JSON.parse(read(dir, "package.json"));
    const id = `${pkg.name} ${pkg.version}`;
    if (found.has(id)) return dir;
    found.set(id, { dir, name: pkg.name, licence: pkg.license });
    if (all) for (const d of Object.keys(pkg.dependencies ?? {})) add(d, dir);
    return dir;
  };
  const own = JSON.parse(read(APP, "package.json"));
  const next = add("next", APP, false);
  add("@swc/helpers", next);
  // Its base styles are in every page's CSS.
  add("tailwindcss", APP, false);
  for (const [name, range] of Object.entries(own.dependencies)) if (name !== "next" && !SERVER_ONLY.test(name) && !range.startsWith("workspace:")) add(name, APP);
  for (const name of IN_NEXT) found.set(`${name}, as part of next`, { dir: path.join(next, "dist/compiled", name), name, licence: "MIT" });
  return found;
}

function consoleNotices() {
  const found = consolePackages();
  const apache = read([...found.values()].find((p) => p.name === "class-variance-authority").dir, "LICENSE");
  const parts = [...found].map(([id, { dir, name, licence }]) => {
    if (!ALLOWED.has(licence)) throw new Error(`${id}: licence ${licence} is not one that notices.mjs knows`);
    const files = fs.readdirSync(dir).filter((f) => LICENCE_FILE.test(f)).sort();
    if (files.length) return { name: `${id} (${licence})`, text: tidy(files.map((f) => read(dir, f)).join("\n")) };
    if (!NO_TEXT[name]) throw new Error(`${id} has no licence text: say whose it is in NO_TEXT`);
    return { name: `${id} (${licence})`, text: tidy(`${NO_TEXT[name]}\n\n${licence === "MIT" ? MIT : apache.slice(apache.search(/^\s*Apache License/m))}`) };
  });
  const notice = read(ROOT, "NOTICE");
  const part = (title) => {
    const at = notice.indexOf(`${title}\n===`);
    if (at < 0) throw new Error(`NOTICE has no section "${title}"`);
    const rest = notice.slice(at);
    const end = rest.slice(title.length).search(/\n\n\n/);
    return tidy(end < 0 ? rest : rest.slice(0, end + title.length));
  };
  return `PixelRoll's web pages contain the work of others. PixelRoll itself is free
software under the GNU Affero General Public License, version 3; the link
"Source code" on its pages leads to it.

${part("Data from others")}

${part("Fonts, icons and pictures of the console")}

${tidy(read(APP, "src/fonts/OFL.txt"))}

Code
====

Made by tooling/attribution/notices.mjs. A few of these may not be in every page.

${sections(parts)}`;
}

// ── the home agent ────────────────────────────────────────────────────────────

const AGENT = path.join(ROOT, "apps/agent");

function agentNotices() {
  const go = (args, env = {}) => execFileSync("go", args, { cwd: AGENT, encoding: "utf8", env: { ...process.env, CGO_ENABLED: "0", ...env } });
  const mods = new Map();
  for (const GOOS of ["linux", "darwin", "windows"])
    for (const line of go(["list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}{{end}}", "."], { GOOS }).split("\n").filter(Boolean)) mods.set(...line.split("\t"));
  const parts = [...mods].map(([name, dir]) => {
    const files = fs.readdirSync(dir).filter((f) => LICENCE_FILE.test(f)).sort();
    if (!files.length) throw new Error(`${name} has no licence text`);
    const text = tidy(files.map((f) => read(dir, f)).join("\n"));
    if (!/Redistribution and use in source and binary forms|Permission (is hereby granted|to use, copy, modify, and distribute)/.test(text)) throw new Error(`${name}: read its licence, and teach notices.mjs about it`);
    return { name, text };
  });
  parts.push({ name: "The Go standard library and runtime", text: tidy(read(go(["env", "GOROOT"]).trim(), "LICENSE")) });
  return `pixelroll-agent is free software under the GNU Affero General Public License,
version 3, whose text is at the end. Its source code is at
https://github.com/marvelvarghese/pixelroll, in apps/agent.

It contains the work of others:

${sections(parts)}
${"-".repeat(72)}
pixelroll-agent

${tidy(read(ROOT, "LICENSE"))}`;
}

// ──────────────────────────────────────────────────────────────────────────────

const FILES = {
  agent: { file: "apps/agent/third-party.txt", make: agentNotices },
  console: { file: "apps/web-console-next/public/third-party.txt", make: consoleNotices },
};

function main([what, only]) {
  if ((what !== "--write" && what !== "--check") || (only && !FILES[only])) {
    console.error("usage: notices.mjs --write|--check [agent|console]");
    return 2;
  }
  let stale = 0;
  for (const [name, { file, make }] of Object.entries(FILES)) {
    if (only && only !== name) continue;
    const text = make();
    const at = path.join(ROOT, file);
    if (what === "--write") fs.writeFileSync(at, text);
    else if (!fs.existsSync(at) || fs.readFileSync(at, "utf8") !== text) {
      console.error(`${file} is not what the dependencies are now: node tooling/attribution/notices.mjs --write ${name}`);
      stale++;
      continue;
    }
    console.log(`${file}: ok`);
  }
  return stale ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
