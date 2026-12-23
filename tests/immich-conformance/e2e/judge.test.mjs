import assert from "node:assert/strict";
import test from "node:test";
import { judge, summary } from "./judge.mjs";

const run = (results, expected = {}, specs = Object.keys(results)) => judge(specs, results, expected);
const pass = (name) => ({ name, passed: true, said: "" });
const fail = (name) => ({ name, passed: false, said: "no" });

test("a failure needs a reason", () => {
  assert.deepEqual(run({ a: [pass("x"), fail("y")] }).counts, { pass: 1, "expected fail": 0, fail: 1, "not expected": 0 });
  assert.deepEqual(run({ a: [pass("x"), fail("y")] }, { a: { y: "off" } }).counts, { pass: 1, "expected fail": 1, fail: 0, "not expected": 0 });
});
test("a reason for a test that passes has to go", () => {
  assert.equal(run({ a: [pass("x")] }, { a: { x: "off" } }).counts["not expected"], 1);
});
test("a file that is off may still have tests that pass", () => {
  assert.deepEqual(run({ a: [pass("x"), fail("y")] }, { a: { "*": "off" } }).counts, { pass: 1, "expected fail": 1, fail: 0, "not expected": 0 });
});
test("a file that did not run is a failure, whatever was expected of it", () => {
  assert.equal(run({ a: [] }, { a: { "*": "off" } }).counts.fail, 1);
  assert.equal(judge(["a", "b"], { a: [pass("x")] }, {}).counts.fail, 1);
});
test("a reason for a test, or a file, that is not there is told", () => {
  assert.deepEqual(run({ a: [pass("x")] }, { $comment: "", a: { z: "off" }, gone: { "*": "off" } }).unknown, ["a: z", "gone"]);
});
test("the summary names what failed", () => {
  assert.match(summary(run({ a: [fail("y | z")] })), /\*\*fail\*\* a: y \\\| z: no/);
});
