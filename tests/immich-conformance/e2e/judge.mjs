// What each test's result means, beside what expected.json says of it. Its
// shape: { "<spec>": { "*"?: why, "<test>": why } }. "*" is for a file about
// something PixelRoll does not have at all; a test in it that passes, passes.

export function judge(specs, results, expected) {
  const tests = [];
  const unknown = [];
  for (const spec of specs) {
    const { "*": all, ...each } = expected[spec] ?? {};
    const got = results[spec] ?? [];
    if (got.length === 0) tests.push({ spec, name: "(the whole file)", is: "fail", said: "no test in it was found or run" });
    for (const t of got) {
      const why = each[t.name] ?? (t.passed ? undefined : all);
      tests.push({ spec, name: t.name, is: t.passed ? (why ? "not expected" : "pass") : why ? "expected fail" : "fail", ...(why ? { why } : {}), ...(t.said ? { said: t.said } : {}) });
    }
    const names = new Set(got.map((t) => t.name));
    unknown.push(...Object.keys(each).filter((n) => !names.has(n)).map((n) => `${spec}: ${n}`));
  }
  unknown.push(...Object.keys(expected).filter((s) => s !== "$comment" && !specs.includes(s)));
  const counts = { pass: 0, "expected fail": 0, fail: 0, "not expected": 0 };
  for (const t of tests) counts[t.is]++;
  return { counts, tests, unknown };
}

export function summary({ counts: n, tests, unknown }) {
  const specs = [...new Set(tests.map((t) => t.spec))];
  const of = (spec, is) => tests.filter((t) => t.spec === spec && t.is === is);
  const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
  const reasons = (spec) => {
    const by = new Map();
    for (const t of of(spec, "expected fail")) by.set(t.why, (by.get(t.why) ?? 0) + 1);
    return [...by].map(([why, k]) => `${k}: ${cell(why)}`).join("; ");
  };
  return [
    "## Immich's e2e API suite at the pinned tag", "",
    `**${n.pass} pass, ${n["expected fail"]} are expected to fail, ${n.fail} fail**${n["not expected"] ? `, ${n["not expected"]} pass that were expected to fail` : ""}.`, "",
    "| File | Pass | Expected to fail, and why | Fail |", "|---|---|---|---|",
    ...specs.map((s) => `| ${s} | ${of(s, "pass").length} | ${reasons(s)} | ${of(s, "fail").length || ""} |`), "",
    ...tests.filter((t) => t.is === "fail" || t.is === "not expected").map((t) => `- **${t.is}** ${t.spec}: ${cell(t.name)}: ${cell(t.said ?? t.why ?? "")}`),
    ...unknown.map((u) => `- **expected.json names a test that is not there:** ${cell(u)}`), "",
  ].join("\n");
}
