#!/usr/bin/env node
// Storage policies, pools, repairs, scrubs and rebalances on stage
// (placement), as one signed-in person.
//
//   API_URL=https://… node tests/photos-worker/stage/placement.mjs [only-groups-with-this]
//
// Signs in the same stage test user as groups.mjs. No storage is connected
// there, so no photo is copied, moved or deleted: this shows that the routes, the
// tables and the planner are there. The rest is in src/placement-*.test.ts, and
// needs a real connection on stage. Changes nothing. Exits 1 when a check fails.

const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
if (!API) {
  console.error("API_URL is required");
  process.exit(2);
}

async function call(method, path, token, body) {
  const res = await fetch(`${API}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const start = await call("POST", "/v1/auth/login/start", undefined, { email: EMAIL });
const code = start.json?.data?.delivery?.code;
if (!code) throw new Error(`no login code came back (status ${start.status}): this runs on stage only`);
const done = await call("POST", "/v1/auth/login/complete", undefined, { challengeId: start.json.data.challengeId, code });
const token = done.json?.data?.accessToken ?? done.json?.data?.token ?? done.json?.data?.session?.token;
const org = (await call("GET", "/v1/organizations", token)).json?.data?.organizations?.[0]?.id;
if (!token || !org) throw new Error("the test user has no session or no workspace");

let failed = 0;
let group = "";
/** Answers the response's data; checks its status (and error code), and what else it is given. */
async function expect(status, method, path, body, check = () => true, as = token) {
  const [want, errorCode] = Array.isArray(status) ? status : [status];
  const r = await call(method, `/v1/organizations/${org}${path}`, as, body);
  // "No such pool" is what is asked for; "Route not found" is a Worker without it.
  let ok = r.status === want && (errorCode === undefined || r.json?.error?.code === errorCode) && !/^Route not found/.test(r.json?.error?.message ?? "");
  try {
    ok &&= Boolean(check(r.json?.data, r.json));
  } catch {
    ok = false;
  }
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✕"} ${group}: ${method} ${path} → ${r.status}${ok ? "" : ` ${JSON.stringify(r.json).slice(0, 400)}`}`);
  return r.json?.data;
}
const ghost = (kind) => `${kind}_${"0".repeat(26)}`;
const list = (d) => Array.isArray(d);
const any = (pool, count = 1) => [{ match: { any: true }, copies: [{ pool, count }] }];

const groups = {
  async policies() {
    await expect(200, "GET", "/storage/pools", undefined, list);
    await expect(200, "GET", "/storage/policies", undefined, list);
    // Without a connection there is no pool, and so no policy: each says what is wrong.
    await expect([400, "validation_failed"], "POST", "/storage/pools", { name: "x", connectionIds: [] });
    await expect([400, "policy_invalid"], "POST", "/storage/policies", { name: "x", rules: any(ghost("pol")) }, (_d, j) => j.error.details.problems[0].at === "rules[0].copies[0].pool");
    await expect([400, "policy_invalid"], "POST", "/storage/policies:dry-run", { rules: any(ghost("pol")) });
    for (const p of [`/storage/pools/${ghost("pol")}`, `/storage/policies/${ghost("plc")}`]) await expect([404, "not_found"], "GET", p);
  },
  async plans() {
    const connections = ["a", "b", "c"].map((id) => ({ id, role: "primary", failureDomain: { provider: id === "c" ? "b" : id } }));
    const assets = Array.from({ length: 20 }, (_, i) => ({ id: `ast_${i}`, sizeBytes: 10 }));
    // The planner itself, with storage that is made up: two copies, never both with provider b.
    await expect(200, "POST", "/storage/placement:dry-run", { assets, connections, pools: [{ id: "p", members: ["a", "b", "c"] }], rules: any("p", 2) }, (d) => d.plans.length === 20 && d.plans.every((x) => x.targets.length === 2 && x.targets.includes("a")));
  },
  async repairs() {
    await expect(200, "GET", "/storage/repairs", undefined, (d) => list(d.items) && typeof d.counts === "object");
    await expect([400, "validation_failed"], "GET", "/storage/repairs?cursor=nope");
    await expect(200, "GET", "/storage/health", undefined, (d) => d.replicas !== null && d.connections !== null);
  },
  async library() {
    const lib = (await expect(200, "GET", "/photos/tenants/current", undefined, (d) => d.libraries.length > 0)).libraries[0];
    await expect(200, "PATCH", `/photos/libraries/${lib.id}`, { name: lib.name }, (d) => d.name === lib.name && d.policyId === lib.policyId);
    // The policy it follows already: nothing changes. The keeper is asked to look at the workspace's photos; what it does is not seen here.
    await expect(200, "PATCH", `/photos/libraries/${lib.id}`, { policyId: lib.policyId }, (d) => d.policyId === lib.policyId);
    await expect([400, "validation_failed"], "PATCH", `/photos/libraries/${lib.id}`, { policyId: ghost("plc") });
    await expect([404, "not_found"], "PATCH", `/photos/libraries/${ghost("lib")}`, { name: "x" });
  },
  async scrubs() {
    await expect(200, "GET", "/storage/scrubs", undefined, list);
    await expect([404, "not_found"], "GET", `/storage/scrubs/${ghost("scr")}`);
    await expect(200, "GET", "/storage/rebalances", undefined, list);
    await expect([404, "not_found"], "POST", `/storage/rebalances/${ghost("rbl")}:cancel`);
    await expect([404, "not_found"], "POST", `/storage/pools/${ghost("pol")}:rebalance`);
  },
};

/** What comes with PXP5: shards in the planner, and no encrypted library before the encryption was reviewed. */
groups.protection = async () => {
  const connections = ["a", "b", "c"].map((id) => ({ id, role: "primary", failureDomain: { provider: id } }));
  await expect(200, "POST", "/storage/placement:dry-run", { assets: [{ id: "ast_1", sizeBytes: 10 }], connections, pools: [{ id: "p", members: ["a", "b", "c"] }], rules: [{ match: { any: true }, copies: [], erasure: { pool: "p", k: 2, m: 1 } }] }, (d) => new Set(d.plans[0].shards).size === 3);
  const { encryptedLibraries, libraries } = await expect(200, "GET", "/photos/tenants/current", undefined, (d) => d.encryptedLibraries === false);
  // Where it is switched on, asking would make one.
  if (encryptedLibraries !== false) return;
  const encryption = { keyId: "0".repeat(16), keyCheck: "0".repeat(32), kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: btoa("0".repeat(16)) }, wrappedKey: btoa("0".repeat(60)) };
  await expect([409, "feature_off"], "POST", "/photos/libraries", { name: "x", encryption, recoveryKeySaved: true });
  await expect([409, "feature_off"], "PUT", `/photos/libraries/${libraries[0].id}/encryption`, { ...encryption, recoveryKeySaved: true });
  await expect([404, "not_found"], "GET", `/photos/libraries/${libraries[0].id}/encryption`);
};

for (const [name, run] of Object.entries(groups)) {
  if (!name.includes(process.argv[2] ?? "")) continue;
  group = name;
  await run().catch((err) => {
    failed++;
    console.log(`✕ ${name}: ${err.message}`);
  });
}
group = "no session";
for (const path of ["/storage/pools", "/storage/policies", "/storage/repairs", "/storage/scrubs"]) await expect(401, "GET", path, undefined, undefined, null);
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
