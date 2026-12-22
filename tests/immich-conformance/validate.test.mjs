// node --test tests/immich-conformance/validate.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validate } from "./validate.mjs";

const { schemas } = JSON.parse(fs.readFileSync(new URL("./schemas/immich-px4.json", import.meta.url), "utf8"));
const v = (name, value) => validate(schemas, { $ref: `#/components/schemas/${name}` }, value);

test("accepts a conforming body", () => {
  assert.deepEqual(v("ServerVersionResponseDto", { major: 4, minor: 0, patch: 1, prerelease: null, featureLevel: 5 }), []);
});

test("names a missing field, a wrong type, a bad enum and a bad uuid", () => {
  assert.ok(v("ServerVersionResponseDto", { major: 4, minor: 0, patch: 1, featureLevel: 5 }).includes("$.prerelease: missing"));
  assert.ok(v("ServerVersionResponseDto", { major: "4", minor: 0, patch: 1, prerelease: null, featureLevel: 5 }).some((p) => p.includes("string where integer")));
  assert.ok(v("AssetMediaResponseDto", { id: "x", status: "uploaded" }).some((p) => p.includes("not in")));
  assert.ok(v("AssetMediaResponseDto", { id: "x", status: "created" }).includes("$.id: not a uuid"));
});

test("follows $ref into nested objects", () => {
  const problems = v("PublicConfigDto", { ffmpeg: { realtime: {} }, map: {}, oauth: {}, passkey: {}, passwordLogin: {}, server: {} });
  assert.ok(problems.includes("$.ffmpeg.realtime.enabled: missing"));
});
