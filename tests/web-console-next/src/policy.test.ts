import type { PolicyRule } from "@saas/contracts/placement";
import { FIELDS, formOf, locksOfPool, locksToAccept, newRule, PRESETS, presetRules, ruleText, rulesOf, serverProblems, warningText, type Field } from "@web-console-next/components/photos/policy";
import { parsePolicy } from "../../../packages/placement/src/policy";

const ulid = (n: number) => String(n).padStart(26, "0");
const POOLS = [1, 2, 3].map((n) => `pol_${ulid(n)}`);
const pools = new Map(POOLS.map((id) => [id, { id, strategy: "rendezvous" as const, members: [] }]));

/** Any policy the API takes. */
function anyRules(seed: number): PolicyRule[] {
  let s = seed;
  const r = (n: number) => ((s = (s * 48271) % 2147483647), s % n);
  const pick = <T>(xs: readonly T[]): T => xs[r(xs.length)]!;
  const value: Record<Field, () => unknown> = {
    kind: () => pick(["image", "video", "raw", "live"]),
    favourite: () => r(2) === 0,
    album: () => `alb_${ulid(r(9))}`,
    owner: () => `usr_${r(99)}`,
    age_gt_days: () => r(36_501),
    size_gt: () => pick([0, 1, 1023, 1024, 1536, 5 * 1024 ** 2, 1024 ** 3, r(2 ** 31)]),
    size_lt: () => pick([1, 1023, 1024 ** 2, 3 * 1024 ** 3, 1 + r(2 ** 31)]),
    mime: () => pick(["image/jpeg", "image/*", "video/mp4"]),
  };
  return Array.from({ length: 1 + r(5) }, (): PolicyRule => {
    const fields = (Object.keys(FIELDS) as Field[]).filter(() => r(3) === 0).sort(() => r(3) - 1);
    const thumbs = r(6) === 0;
    const match = thumbs ? { kind: "thumbnail" } : fields.length ? Object.fromEntries(fields.map((f) => [f, value[f]()])) : { any: true };
    return { match: match as PolicyRule["match"], copies: Array.from({ length: 1 + r(3) }, () => ({ pool: pick(POOLS), count: 1 + r(3) })), ...(r(2) ? { spread: pick(["account", "provider", "location"] as const) } : {}) };
  });
}

it("reads any policy into the form and writes the very same JSON, which the API keeps as it is", () => {
  for (let seed = 1; seed <= 2000; seed++) {
    const rules = anyRules(seed);
    const back = rulesOf(formOf(rules));
    expect(JSON.stringify(back)).toBe(JSON.stringify({ rules }));
    expect(JSON.stringify(parsePolicy({ rules }, pools))).toBe(JSON.stringify({ policy: { rules } }));
  }
});

it("writes a size the way it was meant", () => {
  const size = (n: number) => formOf([{ match: { size_gt: n }, copies: [{ pool: POOLS[0]!, count: 1 }] }])[0]!.conditions[0];
  expect([1.5 * 1024 ** 3, 100 * 1024 ** 2, 1000].map((n) => `${size(n)!.value} ${size(n)!.unit}`)).toEqual(["1.5 GB", "100 MB", "1000 B"]);
});

it("carries along what it has no field for", () => {
  const rules = [{ match: { favourite: true, rating_gt: 3 }, copies: [{ pool: POOLS[0], count: 1 }], encrypt: true, lock: null }] as unknown as PolicyRule[];
  expect(rulesOf(formOf(rules))).toEqual({ rules });
});

it("says what is wrong, and where", () => {
  const f = { ...newRule(""), conditions: [{ field: "size_gt" as const, value: "big", unit: "MB" as const }, { field: "mime" as const, value: "JPEG" }, { field: "album" as const, value: "" }], copies: [{ pool: "", count: "0" }] };
  expect(rulesOf([f])).toEqual({ problems: { "0.conditions.0": "Enter a size.", "0.conditions.1": expect.stringContaining("image/jpeg"), "0.conditions.2": "Choose an album.", "0.copies.0.count": "1 to 10.", "0.copies.0.pool": "Choose a pool." } });
  expect(rulesOf([])).toEqual({ problems: { "": "A policy needs at least one rule." } });
  const twice = { ...newRule(POOLS[0]!), conditions: [{ field: "kind" as const, value: "video" }, { field: "kind" as const, value: "raw" }] };
  expect(rulesOf([twice])).toEqual({ problems: { "0.conditions.1": "This is in the rule already." } });
  const thumbs = { ...newRule(POOLS[0]!), conditions: [{ field: "kind" as const, value: "thumbnail" }, { field: "size_gt" as const, value: "1", unit: "MB" as const }] };
  expect(rulesOf([thumbs])).toEqual({ problems: { "0.conditions.1": "This does not go with thumbnails." } });
});

it("asks for nothing the API would refuse: what the form passes, the API takes", () => {
  for (const [field, { start }] of Object.entries(FIELDS)) {
    const value = field === "album" ? `alb_${ulid(1)}` : field === "owner" ? "usr_1" : start;
    const made = rulesOf([{ ...newRule(POOLS[0]!), conditions: [{ field: field as Field, value, ...(field.startsWith("size") ? { unit: "MB" as const } : {}) }] }]);
    expect(made).toHaveProperty("rules");
    expect(parsePolicy(made, pools)).toHaveProperty("policy");
  }
  for (const p of PRESETS) expect(parsePolicy({ rules: presetRules(p, POOLS[0]!) }, pools)).toHaveProperty("policy");
});

it("puts the API's own complaints where they belong", () => {
  const form = formOf([{ match: { any: true }, copies: [{ pool: POOLS[0]!, count: 1 }] }, { match: { favourite: true, kind: "raw" }, copies: [{ pool: "pol_x", count: 1 }] }]);
  expect(serverProblems([{ at: "rules[1].copies[0].pool", problem: "a pool of this workspace" }, { at: "rules[1].match.kind", problem: "no" }, { at: "rules[1].copies", problem: "x" }, { at: "rules[0].lock", problem: "not available yet" }, { at: "name", problem: "?" }], form)).toEqual({
    "1.copies.0.pool": "A pool of this workspace.", "1.conditions.1": "No.", "1.copies": "X.", "0.lock": "Not available yet.", "": "name: ?",
  });
  expect(warningText({ at: "rules[1].copies[0]", problem: "the pool has 1 usable connection for 2 copies" })).toBe("Rule 2: The pool has 1 usable connection for 2 copies.");
});

it("says a rule in a sentence", () => {
  const names = { pool: (id: string) => (id === POOLS[0] ? "Ours" : "Off site"), album: () => "Nepal", person: () => "Lin" };
  expect(ruleText({ match: { any: true }, copies: [{ pool: POOLS[0]!, count: 1 }, { pool: POOLS[1]!, count: 2 }] }, names)).toBe("Every photo: 1 copy in Ours, 2 in Off site.");
  expect(ruleText({ match: { kind: "video", size_gt: 1024 ** 3, album: "alb" }, copies: [{ pool: POOLS[0]!, count: 2 }] }, names)).toBe("Videos, larger than 1 GB, in Nepal: 2 copies in Ours.");
});

describe("locks and pieces", () => {
  const whole = { match: { any: true as const }, copies: [{ pool: POOLS[0]!, count: 1 }] };
  const locked = (days: number, mode: "governance" | "compliance" = "compliance") => ({ ...whole, lock: { pool: POOLS[0]!, days, mode } });
  const sharded = { match: { kind: "video" as const }, copies: [], erasure: { pool: POOLS[1]!, k: 4, m: 2 } };

  it("come out of the form as they went in, and the API takes them", () => {
    for (const rules of [[locked(30)], [sharded], [{ ...locked(1, "governance"), erasure: sharded.erasure }]]) {
      expect(rulesOf(formOf(rules))).toEqual({ rules });
      expect(parsePolicy({ rules }, pools)).toHaveProperty("policy");
    }
  });

  it("say what is wrong with them", () => {
    const [f] = formOf([{ ...locked(30), erasure: { pool: POOLS[1]!, k: 4, m: 2 } }]);
    expect(rulesOf([{ ...f!, lock: { pool: "pol_else", days: "0", mode: "governance" }, pieces: { pool: "", k: "1", m: "" } }])).toEqual({
      problems: { "0.lock.days": "1 to 3,650 days.", "0.lock.pool": expect.stringContaining("keeps a copy in"), "0.erasure.pool": "Choose a pool.", "0.erasure.k": "2 or more.", "0.erasure.m": "1 or more." },
    });
    expect(rulesOf([{ ...f!, copies: [], lock: null, pieces: null }])).toEqual({ problems: { "0.copies": "A rule asks for at least one copy." } });
  });

  it("a lock nobody can take off is asked about whenever other photos could get it", () => {
    const [hard, other]: PolicyRule[] = [locked(30), { match: { kind: "video" }, copies: [{ pool: POOLS[1]!, count: 1 }] }];
    const was = { rules: [other!, hard!], isDefault: false };
    expect(locksToAccept({ rules: [hard!], isDefault: false }, null)).toEqual([hard!]);
    expect(locksToAccept(was, was)).toEqual([]);
    const asked = (rules: PolicyRule[], isDefault = false) => locksToAccept({ rules, isDefault }, was).length;
    expect(asked([other!, locked(31)])).toBe(1);
    // The rule itself is as it was, but more photos come to it.
    expect(asked([hard!])).toBe(1);
    expect(asked([hard!, other!])).toBe(1);
    expect(asked([{ ...other!, match: { kind: "video", favourite: true } }, hard!])).toBe(1);
    expect(asked(was.rules, true)).toBe(1);
    expect(asked([other!, locked(30, "governance")])).toBe(0);
  });
  it("so is a pool such a lock is in, when what is in it changes", () => {
    const pool = { id: POOLS[0]!, name: "Ours", strategy: "rendezvous" as const, connectionIds: ["b", "a"], createdAt: "" };
    const at = (id: string, next: Partial<typeof pool>, mode: "compliance" | "governance" = "compliance") => locksOfPool([{ rules: [locked(30, mode)] }], { ...pool, id }, { ...pool, ...next }).length;
    expect(at(pool.id, { connectionIds: ["a", "b", "c"] })).toBe(1);
    expect(at(pool.id, { strategy: "fill" as never })).toBe(1);
    expect(at(pool.id, { name: "Mine", connectionIds: ["a", "b"] })).toBe(0);
    expect(at(POOLS[1]!, { connectionIds: ["c"] })).toBe(0);
    expect(at(pool.id, { connectionIds: ["c"] }, "governance")).toBe(0);
  });

  it("are said in the sentence", () => {
    const names = { pool: (id: string) => (id === POOLS[0] ? "Ours" : "Off site"), album: () => "", person: () => "" };
    expect(ruleText(locked(30), names)).toBe("Every photo: 1 copy in Ours. The copy in Ours is locked for 30 days, and nobody can take that back.");
    expect(ruleText(locked(30, "governance"), names)).toBe("Every photo: 1 copy in Ours. The copy in Ours is locked for 30 days.");
    expect(ruleText(sharded, names)).toBe("Videos: pieces in Off site, any 4 of 6 enough.");
  });
});
