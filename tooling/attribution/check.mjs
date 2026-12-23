#!/usr/bin/env node
// The attribution check (pixelroll-open-source PXO-2).
//
// PixelRoll is AGPL-3.0 and carries files derived from Immich (AGPL-3.0).
// Attribution is checked here, not remembered: NOTICE's "Ported files" list
// and the tree are held to each other, and CI fails when they disagree.
//
// A ported file says where it came from on its first lines (code, Markdown)
// or in its top-level "$comment" (JSON, which has no comments):
//
//   Ported from immich-app/immich <path> @ <commit> (AGPL-3.0)
//
// The rules, each reported with the file it names:
//   listed-missing    a file NOTICE lists is not in the tree
//   header-missing    a file NOTICE lists has no header
//   header-mismatch   its header names another path or commit than NOTICE
//   header-malformed  a header without a 40-hex commit or AGPL-3.0
//   unlisted-header   a file carries a header NOTICE does not list
//   unheaded-ported   a file under a ported directory (PORTED_DIRS) has none
//   unheaded-upstream a code or data file names immich-app/immich and has none
//
// Usage: node tooling/attribution/check.mjs [--root <dir>]
// The file list is `git ls-files` (tracked and untracked, not ignored).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const UPSTREAM = "immich-app/immich";
export const LICENSE = "AGPL-3.0";

/** Directories that hold only derived files (their .md notes excepted). */
export const PORTED_DIRS = ["packages/contracts/immich/", "tests/immich-conformance/schemas/"];

/** Paths that may name the upstream without being ported: prose, this check, and the tools that read the upstream. */
const PROSE = [/^specs\//, /^docs\//, /^ai\//, /\.md$/i, /^NOTICE$/, /^LICENSE$/, /^tooling\/attribution\//, /^tooling\/immich\//];

/** Files read for the upstream's name: code and data, by extension. */
const SOURCE_EXT = /\.(c|m)?(j|t)sx?$|\.json$|\.ya?ml$|\.sql$|\.dart$|\.svelte$|\.css$|\.html$/i;

const HEADER_RE = /Ported from (\S+) (\S+) @ (\S+) \((\S+?)\)/;

/** NOTICE's "Ported files": `<path>` then `<= <upstream> <upstream path> @ <commit> (<licence>)`. */
export function parseNotice(text) {
  const start = text.search(/^Ported files\n=+$/m);
  if (start < 0) return { entries: [], problems: [{ rule: "notice-malformed", file: "NOTICE", detail: 'no "Ported files" section' }] };
  const rest = text.slice(start).split("\n").slice(2);
  const end = rest.findIndex((l, i) => i > 0 && /^=+$/.test(l));
  const section = (end > 0 ? rest.slice(0, end - 1) : rest).join("\n");
  const entries = [];
  const re = /^ {2}(\S+)\n\s+<= (\S+) (\S+)\n\s+@ (\S+) \((\S+?)\)/gm;
  for (let m; (m = re.exec(section)); ) {
    entries.push({ file: m[1], upstream: m[2], upstreamPath: m[3], commit: m[4], license: m[5] });
  }
  return { entries, problems: [] };
}

/** The header a file carries, or null. JSON: its top-level "$comment"; anything else: its first 5 lines. */
export function readHeader(file, text) {
  if (file.endsWith(".json")) {
    let comment;
    try {
      comment = JSON.parse(text)?.$comment;
    } catch {
      comment = text.slice(0, 2000);
    }
    const m = typeof comment === "string" ? HEADER_RE.exec(comment) : null;
    return m ? { upstream: m[1], upstreamPath: m[2], commit: m[3], license: m[4] } : null;
  }
  const head = text.split("\n").slice(0, 5).join("\n");
  const m = HEADER_RE.exec(head);
  return m ? { upstream: m[1], upstreamPath: m[2], commit: m[3], license: m[4] } : null;
}

/**
 * The check itself: `files` are repo-relative paths, `read(path)` returns a
 * file's text (or null when it is not there). Returns the problems found.
 */
export function check({ files, read }) {
  const problems = [];
  const noticeText = read("NOTICE");
  if (noticeText == null) return [{ rule: "notice-missing", file: "NOTICE", detail: "the repository has no NOTICE" }];
  const notice = parseNotice(noticeText);
  problems.push(...notice.problems);
  const listed = new Map(notice.entries.map((e) => [e.file, e]));
  const tree = new Set(files);

  for (const e of notice.entries) {
    if (e.license !== LICENSE || !/^[0-9a-f]{40}$/.test(e.commit)) {
      problems.push({ rule: "header-malformed", file: "NOTICE", detail: `${e.file}: needs a 40-hex commit and (${LICENSE})` });
    }
    const text = tree.has(e.file) ? read(e.file) : null;
    if (text == null) {
      problems.push({ rule: "listed-missing", file: e.file, detail: "listed in NOTICE but not in the tree" });
      continue;
    }
    const h = readHeader(e.file, text);
    if (!h) {
      problems.push({ rule: "header-missing", file: e.file, detail: `listed in NOTICE; add "Ported from ${e.upstream} ${e.upstreamPath} @ ${e.commit} (${e.license})"` });
    } else if (h.upstream !== e.upstream || h.upstreamPath !== e.upstreamPath || h.commit !== e.commit || h.license !== e.license) {
      problems.push({ rule: "header-mismatch", file: e.file, detail: `header names ${h.upstream} ${h.upstreamPath} @ ${h.commit} (${h.license}); NOTICE names ${e.upstream} ${e.upstreamPath} @ ${e.commit} (${e.license})` });
    }
  }

  for (const file of files) {
    if (listed.has(file) || PROSE.some((re) => re.test(file))) continue;
    const inPortedDir = PORTED_DIRS.some((d) => file.startsWith(d));
    if (!inPortedDir && !SOURCE_EXT.test(file)) continue;
    const text = read(file);
    if (text == null) continue;
    const h = readHeader(file, text);
    if (h) {
      problems.push({ rule: "unlisted-header", file, detail: "carries a ported-from header but NOTICE does not list it" });
      if (h.license !== LICENSE || !/^[0-9a-f]{40}$/.test(h.commit)) problems.push({ rule: "header-malformed", file, detail: `needs a 40-hex commit and (${LICENSE})` });
    } else if (inPortedDir) {
      problems.push({ rule: "unheaded-ported", file, detail: `${PORTED_DIRS.find((d) => file.startsWith(d))} holds only files derived from ${UPSTREAM}: add the header and list it in NOTICE` });
    } else if (text.includes(UPSTREAM)) {
      problems.push({ rule: "unheaded-upstream", file, detail: `names ${UPSTREAM}: if it is ported, add the header and list it in NOTICE` });
    }
  }
  return problems;
}

function main() {
  const i = process.argv.indexOf("--root");
  const root = path.resolve(i >= 0 ? process.argv[i + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."));
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const read = (f) => {
    try {
      return fs.readFileSync(path.join(root, f), "utf8");
    } catch {
      return null;
    }
  };
  const problems = check({ files, read });
  const listed = parseNotice(read("NOTICE") ?? "").entries.length;
  if (problems.length === 0) {
    console.log(`attribution: ok (${listed} ported files listed in NOTICE, ${files.length} files checked)`);
    return;
  }
  for (const p of problems) {
    // GitHub annotates the file in the pull request's diff.
    if (process.env.GITHUB_ACTIONS) console.log(`::error file=${p.file},title=attribution ${p.rule}::${p.detail}`);
    console.log(`${p.file}: ${p.rule}: ${p.detail}`);
  }
  console.log(`attribution: ${problems.length} problem(s). See NOTICE ("Ported files") for the convention.`);
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
