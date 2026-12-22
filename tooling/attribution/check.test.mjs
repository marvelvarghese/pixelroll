import { test } from "node:test";
import assert from "node:assert/strict";
import { check, parseNotice, readHeader } from "./check.mjs";

// PXO-2: the attribution check, on small trees held in memory.

const C = "276e3c4d6ad2090ae82fbd530a3cef6912ecae1a";
const NOTICE = (entries) => `PixelRoll

Ported files
============

Each file below carries a header.

  // Ported from immich-app/immich <path> @ <commit> (AGPL-3.0)

${entries}

Built on
========

The cirrus baseline.
`;
const ENTRY = (file, up = "open-api/immich-openapi-specs.json", commit = C) => `  ${file}\n    <= immich-app/immich ${up}\n       @ ${commit} (AGPL-3.0)`;
const jsonHeaded = (up = "open-api/immich-openapi-specs.json", commit = C) =>
  JSON.stringify({ $comment: `Ported from immich-app/immich ${up} @ ${commit} (AGPL-3.0). Tag v4.0.1.`, a: 1 });

function run(tree) {
  const files = Object.keys(tree);
  return check({ files, read: (f) => (f in tree ? tree[f] : null) }).map((p) => `${p.rule} ${p.file}`);
}

test("parses NOTICE's ported files and stops at the next section", () => {
  const { entries } = parseNotice(NOTICE(`${ENTRY("a.json")}\n${ENTRY("b.ts", "server/src/b.ts")}`));
  assert.deepEqual(
    entries.map((e) => [e.file, e.upstream, e.upstreamPath, e.commit, e.license]),
    [
      ["a.json", "immich-app/immich", "open-api/immich-openapi-specs.json", C, "AGPL-3.0"],
      ["b.ts", "immich-app/immich", "server/src/b.ts", C, "AGPL-3.0"],
    ],
  );
});

test("reads a header from a JSON $comment and from a code file's first lines", () => {
  assert.equal(readHeader("x.json", jsonHeaded()).commit, C);
  assert.equal(readHeader("x.ts", `// Ported from immich-app/immich server/src/x.ts @ ${C} (AGPL-3.0)\nexport {};\n`).upstreamPath, "server/src/x.ts");
  assert.equal(readHeader("x.ts", `${"\n".repeat(6)}// Ported from immich-app/immich x @ ${C} (AGPL-3.0)`), null);
  assert.equal(readHeader("x.json", '{"$comment":"from Immich"}'), null);
});

test("a tree that agrees with NOTICE passes", () => {
  assert.deepEqual(
    run({
      NOTICE: NOTICE(ENTRY("packages/contracts/immich/required-fields.json")),
      "packages/contracts/immich/required-fields.json": jsonHeaded(),
      "packages/contracts/immich/PINNED.md": "Pinned to immich-app/immich v4.0.1",
      "apps/x/src/index.ts": "export const x = 1;",
      "specs/epics/e/design.md": "We follow immich-app/immich.",
    }),
    [],
  );
});

test("a file added to a ported directory without a header fails", () => {
  assert.deepEqual(
    run({ NOTICE: NOTICE(""), "packages/contracts/immich/new-schemas.json": '{"a":1}', "tests/immich-conformance/schemas/more.json": "{}" }),
    ["unheaded-ported packages/contracts/immich/new-schemas.json", "unheaded-ported tests/immich-conformance/schemas/more.json"],
  );
});

test("code that names the upstream without a header fails; prose does not", () => {
  assert.deepEqual(
    run({
      NOTICE: NOTICE(""),
      "apps/immich-gateway-worker/src/sync.ts": "// adapted from immich-app/immich server/src/services/sync.service.ts\n",
      "docs/self-host/README.md": "See immich-app/immich.",
    }),
    ["unheaded-upstream apps/immich-gateway-worker/src/sync.ts"],
  );
});

test("a listed file without its header, or with another commit, fails", () => {
  assert.deepEqual(
    run({
      NOTICE: NOTICE(`${ENTRY("a/one.json")}\n${ENTRY("a/two.json")}\n${ENTRY("a/gone.json")}`),
      "a/one.json": '{"x":1}',
      "a/two.json": jsonHeaded("open-api/immich-openapi-specs.json", "0".repeat(40)),
    }),
    ["header-missing a/one.json", "header-mismatch a/two.json", "listed-missing a/gone.json"],
  );
});

test("a header NOTICE does not list fails, and a malformed one is named", () => {
  assert.deepEqual(
    run({ NOTICE: NOTICE(""), "apps/x/src/y.ts": "// Ported from immich-app/immich server/src/y.ts @ main (MIT)\n" }),
    ["unlisted-header apps/x/src/y.ts", "header-malformed apps/x/src/y.ts"],
  );
});

test("no NOTICE, or one without the section, fails", () => {
  assert.deepEqual(run({ "a.ts": "" }), ["notice-missing NOTICE"]);
  assert.deepEqual(run({ NOTICE: "PixelRoll\n" }), ["notice-malformed NOTICE"]);
});
