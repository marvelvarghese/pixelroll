#!/usr/bin/env node
// Imports (PXM) on stage, as one signed-in person.
//
//   API_URL=https://… node tests/photos-worker/stage/imports.mjs [only-groups-with-this]
//
// Signs in the same stage test user as groups.mjs. No storage is connected there,
// so nothing is imported: this shows that the routes, the tables and their
// refusals are there. The rest is in src/imports-*.test.ts. Changes nothing, and ends its session.
// With OUTSIDE_ONLY=1 it signs nobody in, and asks only that nobody gets in: so it runs on prod too.

const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
if (!API) {
  console.error("API_URL is required");
  process.exit(2);
}
const outside = process.env.OUTSIDE_ONLY === "1";

let failed = 0;
let group = "";
const say = (ok, what, more = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✕"} ${group}: ${what}${ok ? "" : ` ${more}`}`);
};
async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${API}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}

let token;
let P = "";
if (!outside) {
  const start = await call("POST", "/v1/auth/login/start", { body: { email: EMAIL } });
  const code = start.json?.data?.delivery?.code;
  if (!code) throw new Error(`no login code came back (status ${start.status}): this runs on stage only`);
  const done = await call("POST", "/v1/auth/login/complete", { body: { challengeId: start.json.data.challengeId, code } });
  token = done.json?.data?.accessToken ?? done.json?.data?.token ?? done.json?.data?.session?.token;
  const org = (await call("GET", "/v1/organizations", { token })).json?.data?.organizations?.[0]?.id;
  if (!token || !org) throw new Error("the test user has no session or no workspace");
  P = `/v1/organizations/${org}/photos`;
}

async function expect(status, method, path, body, check = () => true, opts = {}) {
  const [want, errorCode] = Array.isArray(status) ? status : [status];
  const r = await call(method, `${P}${path}`, { token, body, ...opts });
  // "No such upload" is what is asked for; "Route not found" is a Worker without it.
  let ok = r.status === want && (errorCode === undefined || r.json?.error?.code === errorCode) && !/^Route not found/.test(r.json?.error?.message ?? "");
  try {
    ok &&= Boolean(check(r.json?.data, r));
  } catch {
    ok = false;
  }
  say(ok, `${method} ${path} → ${r.status}`, JSON.stringify(r.json)?.slice(0, 400));
  return r.json?.data;
}

const GHOST = `imp_${"0".repeat(26)}`;
const lib = async () => (await call("GET", `${P}/tenants/current`, { token })).json.data.libraries[0].id;

const signedIn = {
  async imports() {
    const l = await lib();
    await expect(200, "GET", "/imports/sources", undefined, (d) => ["folder", "immich", "takeout", "picker"].every((k) => d.some((s) => s.kind === k && s.notes)));
    await expect(200, "GET", "/imports", undefined, (d) => Array.isArray(d) && d.length === 0);
    await expect([400, "validation_failed"], "POST", `/libraries/${l}/imports`, { kind: "floppy" });
    await expect([404, "not_found"], "POST", `/libraries/lib_${"0".repeat(26)}/imports`, { kind: "folder" });
    // The test user owns the workspace, and it has no such connection.
    for (const kind of ["folder", "takeout"]) {
      await expect([400, "validation_failed"], "POST", `/libraries/${l}/imports`, { kind, connectionId: `con_${"0".repeat(26)}`, folder: "../x" });
      await expect([404, "not_found"], "POST", `/libraries/${l}/imports`, { kind, connectionId: `con_${"0".repeat(26)}`, folder: "Pictures" });
    }
    await expect([409, "no_writable_storage"], "POST", `/libraries/${l}/imports`, { kind: "immich", url: "https://example.com", apiKey: "stage-check-no-key" });
    await expect([409, "no_writable_storage"], "POST", `/libraries/${l}/imports`, { kind: "picker", credential: `isc_${"0".repeat(32)}` });
    for (const [m, end] of [["GET", ""], ["GET", "/items"], ["POST", ":cancel"], ["POST", ":resume"], ["POST", ":undo"]]) await expect([404, "not_found"], m, `/imports/${GHOST}${end}`, m === "POST" ? {} : undefined);
    // Nothing of the refused ones stays.
    await expect(200, "GET", "/imports", undefined, (d) => d.length === 0);
  },
  async "another server's address"() {
    const l = await lib();
    for (const url of ["http://example.com", "https://127.0.0.1", "https://localhost", "https://10.0.0.1", "https://[::1]", "https://169.254.169.254", "https://user:pass@example.com", "nonsense"]) await expect([400, "validation_failed"], "POST", `/libraries/${l}/imports:check`, { kind: "immich", url, apiKey: "stage-check-no-key" });
    await expect(422, "POST", `/libraries/${l}/imports:check`, { kind: "immich", url: "https://example.com", apiKey: "stage-check-no-key" }, (_d, r) => /^source_/.test(r.json.error.code) && !JSON.stringify(r.json).includes("stage-check-no-key"));
  },
  async "Google Photos"() {
    await expect([400, "validation_failed"], "POST", "/imports:connect", { returnTo: "https://example.com" });
    // Until its owner registers a client with Google.
    await expect([409, "provider_not_configured"], "POST", "/imports:connect", { returnTo: "/orgs/x/import" });
  },
};

const only = process.argv[2] ?? "";
for (const [name, run] of Object.entries(outside ? {} : signedIn)) {
  if (!name.includes(only)) continue;
  group = name;
  await run().catch((err) => say(false, "stopped", err.message));
}
group = "no session";
if (outside) P = `/v1/organizations/org_${"0".repeat(32)}/photos`;
for (const path of ["/imports/sources", "/imports", `/imports/${GHOST}`, `/imports/${GHOST}/items`]) await expect(401, "GET", path, undefined, () => true, { token: undefined });
if (token) {
  group = "afterwards";
  const out = await call("POST", "/v1/auth/logout", { token });
  say(out.status === 200, `logged out → ${out.status}`);
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
