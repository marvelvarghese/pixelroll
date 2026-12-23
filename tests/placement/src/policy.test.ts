import { groupsFor, parsePolicy, ruleFor, warnings, watches, type AssetFacts, type PolicyRules, type Pool } from "@saas/placement";
import { conn } from "./rank.test";

const pools = new Map<string, Pool>([["pol_own", { id: "pol_own", strategy: "rendezvous", members: ["nas-1"] }], ["pol_google", { id: "pol_google", strategy: "balance", members: ["google-1", "google-2"] }]]);
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23);
const photo = (over: Partial<AssetFacts> = {}): AssetFacts => ({ kind: "image", mime: "image/jpeg", sizeBytes: 1000, takenAt: NOW - DAY, ownerId: "usr_a", favourite: false, albumIds: [], ...over });
const parsed = (rules: unknown): PolicyRules => {
  const r = parsePolicy({ rules }, pools);
  if ("problems" in r) throw new Error(JSON.stringify(r.problems));
  return r.policy;
};
const problems = (input: unknown) => {
  const r = parsePolicy(input, pools);
  return "problems" in r ? r.problems.map((p) => p.at) : [];
};
const own = [{ pool: "pol_own", count: 1 }];

describe("reading a policy", () => {
  it("takes the design's example", () => {
    const rules = [
      { match: { kind: "thumbnail" }, copies: [...own, { pool: "pol_google", count: 1 }] },
      { match: { favourite: true }, copies: [...own, { pool: "pol_google", count: 1 }], spread: "provider" },
      { match: { any: true }, copies: [{ pool: "pol_google", count: 1 }, ...own], spread: "provider", erasure: null, encrypt: false },
    ];
    expect(parsed(rules).rules.map((r) => r.copies.length)).toEqual([2, 2, 2]);
  });

  it("never lets a rule ask for less than one copy", () => {
    expect(problems({ rules: [{ match: { any: true }, copies: [] }] })).toEqual(["rules[0].copies"]);
    for (const count of [0, -1, 0.5, "1", null, 11]) expect(problems({ rules: [{ match: { any: true }, copies: [{ pool: "pol_own", count }] }] })).toEqual(["rules[0].copies[0].count"]);
  });

  it("says where each thing is wrong, all at once", () => {
    expect(problems({ rules: [{ match: { any: true, kind: "raw" }, copies: own }, { match: { color: "red" }, copies: [{ pool: "pol_theirs", count: 1 }], spread: "planet", note: "x" }], version: 2 })).toEqual([
      "version", "rules[0].match", "rules[1].note", "rules[1].match.color", "rules[1].copies[0].pool", "rules[1].spread",
    ]);
    for (const input of [null, 5, [], { rules: [] }, { rules: "all" }, { rules: Array(51).fill({ match: { any: true }, copies: own }) }]) expect(problems(input)).toEqual(["rules"]);
    expect(problems({ rules: [null] })).toEqual(["rules[0]"]);
    expect(problems({ rules: [{ copies: own }] })).toEqual(["rules[0].match"]);
  });

  it("does not take a name from every object's own properties for a condition", () => {
    const input = JSON.parse('{"rules":[{"match":{"constructor":1,"__proto__":2,"toString":3},"copies":[{"pool":"pol_own","count":1}]}]}') as unknown;
    expect(problems(input)).toEqual(["rules[0].match.constructor", "rules[0].match.__proto__", "rules[0].match.toString"]);
  });

  it("warns of what is allowed but is not a backup, or can never happen", () => {
    const p = parsed([{ match: { any: true }, copies: [{ pool: "pol_google", count: 2 }] }, { match: { kind: "raw" }, copies: own }]);
    expect(warnings(p, pools, [conn("google-1"), conn("google-2"), conn("nas-1")]).map((w) => w.at)).toEqual(["rules[0]", "rules[1]", "rules[1].copies"]);
    expect(warnings(p, pools, [conn("google-1"), conn("nas-1")]).map((w) => w.at)).toContain("rules[0].copies[0]");
  });
});

describe("the rule for a photo", () => {
  const at = (match: unknown, facts: Partial<AssetFacts> = {}) => ruleFor(parsed([{ match, copies: own }]), photo(facts), NOW) !== null;

  it("is the first that matches", () => {
    const p = parsed([{ match: { kind: "raw" }, copies: own }, { match: { favourite: true }, copies: own }, { match: { any: true }, copies: own }]);
    expect([photo({ kind: "raw", favourite: true }), photo({ favourite: true }), photo()].map((f) => ruleFor(p, f, NOW)!.index)).toEqual([0, 1, 2]);
  });

  it("needs all of a match's conditions", () => {
    expect(at({ mime: "image/*", size_gt: 999 })).toBe(true);
    expect(at({ mime: "image/*", size_gt: 1000 })).toBe(false);
    expect(at({ mime: "video/*", size_gt: 1 })).toBe(false);
    expect([at({ mime: "image/jpeg" }), at({ mime: "image/jp" })]).toEqual([true, false]);
    expect([at({ size_lt: 1001 }), at({ size_lt: 1000 })]).toEqual([true, false]);
    expect([at({ age_gt_days: 1 }), at({ age_gt_days: 1 }, { takenAt: NOW - DAY - 1 })]).toEqual([false, true]);
    expect([at({ owner: "usr_a" }), at({ owner: "usr_b" })]).toEqual([true, false]);
    expect([at({ favourite: false }), at({ favourite: true })]).toEqual([true, false]);
    const album = "alb_00000000000000000000000001";
    expect([at({ album }), at({ album }, { albumIds: [album] })]).toEqual([false, true]);
  });

  it("names thumbnails, or leaves them to follow their photo", () => {
    expect(at({ any: true }, { kind: "thumbnail" })).toBe(false);
    expect(at({ favourite: false }, { kind: "thumbnail" })).toBe(false);
    expect(at({ kind: "thumbnail" }, { kind: "thumbnail" })).toBe(true);
  });

  it("falls back to the roles when no rule matches", () => {
    const conns = [conn("nas-1"), conn("google-1", { role: "backup" })];
    expect(groupsFor(parsed([{ match: { kind: "raw" }, copies: own }]), photo(), pools, conns, NOW)).toEqual({ groups: [{ from: ["nas-1"], count: 1 }, { from: ["google-1"], count: 1 }], spread: "provider", rule: null });
    expect(groupsFor(parsed([{ match: { any: true }, copies: [{ pool: "pol_google", count: 2 }], spread: "account" }]), photo(), pools, conns, NOW)).toEqual({ groups: [{ from: ["google-1", "google-2"], count: 2, pool: "pol_google", strategy: "balance" }], spread: "account", rule: 0 });
  });

  it("knows which changes to a photo can change its rule", () => {
    expect(watches(parsed([{ match: { favourite: true }, copies: own }, { match: { age_gt_days: 5 }, copies: own }]))).toEqual({ albums: false, favourite: true, age: true });
  });
});
