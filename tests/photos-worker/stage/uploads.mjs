#!/usr/bin/env node
// Large uploads, the resumable-upload draft, camera folders and what is closed to
// the outside, on stage (large uploads), as one signed-in person.
//
//   API_URL=https://… node tests/photos-worker/stage/uploads.mjs [only-groups-with-this]
//
// Signs in the same stage test user as groups.mjs. No storage is connected there,
// so no byte is stored, and no copy or move runs: this shows that the routes, the
// tables and their refusals are there. The rest is in src/*.test.ts and e2e/, and
// needs a real connection on stage. Changes nothing. Exits 1 when a check fails.
// With OUTSIDE_ONLY=1 it signs nobody in, and asks only what must be closed: so it runs on prod too.
import { execFileSync } from "node:child_process";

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

const GHOST = `ups_${"0".repeat(26)}`;
const DRAFT = { "upload-draft-interop-version": "11" };
const lib = async () => (await call("GET", `${P}/tenants/current`, { token })).json.data.libraries[0].id;

const signedIn = {
  async uploads() {
    const l = await lib();
    const file = { filename: "stage-check.mp4", type: "video/mp4", sizeBytes: 300 * 1024 * 1024, checksum: "0".repeat(40) };
    await expect(200, "GET", "/uploads", undefined, (d) => Array.isArray(d) && d.length === 0);
    await expect([409, "no_connections"], "POST", `/libraries/${l}/uploads`, file);
    await expect([400, "validation_failed"], "POST", `/libraries/${l}/uploads`, { ...file, sizeBytes: 0 });
    await expect([400, "validation_failed"], "POST", `/libraries/${l}/uploads`, { ...file, checksum: "x" });
    await expect([404, "not_found"], "POST", `/libraries/lib_${"0".repeat(26)}/uploads`, file);
    for (const [m, end, b] of [["GET", ""], ["DELETE", ""], ["POST", "/links", { parts: [1] }], ["POST", ":complete", { checksum: "0".repeat(40) }], ["PUT", "/content?offset=0", {}]]) await expect([404, "upload_not_found"], m, `/uploads/${GHOST}${end}`, b);
    // Nothing of the refused ones stays.
    await expect(200, "GET", "/uploads", undefined, (d) => d.length === 0);
  },
  async draft() {
    const l = await lib();
    await expect([409, "no_connections"], "POST", `/libraries/${l}/assets`, undefined, () => true, { headers: { ...DRAFT, "upload-complete": "?0", "upload-length": "300000000", "content-type": "video/mp4", "x-pixelroll-filename": "stage-check.mp4" } });
    await expect([400, "validation_failed"], "POST", `/libraries/${l}/assets`, undefined, (_d, r) => /max-append-size=/.test(r.headers.get("upload-limit") ?? ""), { headers: { ...DRAFT, "upload-complete": "?0", "content-type": "video/mp4" } });
    await expect(404, "HEAD", `/uploads/${GHOST}`, undefined, () => true, { headers: DRAFT });
    await expect([415, "unsupported_media_type"], "PATCH", `/uploads/${GHOST}`, {}, () => true, { headers: { ...DRAFT, "upload-complete": "?1", "upload-offset": "0" } });
    await expect([404, "upload_not_found"], "PATCH", `/uploads/${GHOST}`, undefined, () => true, { headers: { ...DRAFT, "upload-complete": "?1", "upload-offset": "0", "content-type": "application/partial-upload" } });
  },
  async "camera folders"() {
    const l = await lib();
    await expect(200, "GET", "/camera-folders", undefined, (d) => Array.isArray(d));
    await expect([400, "validation_failed"], "POST", "/camera-folders", { folder: "../x" });
    await expect([404, "not_found"], "POST", "/camera-folders", { connectionId: `con_${"0".repeat(26)}`, folder: "Camera Roll", libraryId: l });
    await expect([404, "not_found"], "DELETE", `/camera-folders/cam_${"0".repeat(26)}`);
  },
};

/** As it is written, `..` and all: fetch would tidy the address first. Made-up ids, so nothing could happen even if it got through. */
function raw(method, path, headers) {
  const args = ["-s", "--path-as-is", "-m", "30", "-X", method, "-w", "\n%{http_code}", ...headers.flatMap((h) => ["-H", h]), `${API}${path}`];
  const out = execFileSync("curl", args, { encoding: "utf8" });
  const at = out.lastIndexOf("\n");
  return { status: Number(out.slice(at + 1)), body: out.slice(0, at) };
}
async function closed() {
  const zeros = "0".repeat(32);
  const inside = `internal/organizations/org_${zeros}/members/usr_${zeros}`;
  const as = ["x-internal-actor: membership-worker"];
  for (const [who, headers] of [["nobody", as], ...(token ? [["signed in", [...as, `authorization: Bearer ${token}`]]] : [])]) {
    for (const [method, end] of [["POST", ":ended"], ["GET", "/sharing"]]) {
      for (const way of ["/v1/", "/v1/organizations/org_x/photos/../../../", "/v1/organizations/org_x/photos/%2e%2e/%2e%2e/%2e%2e/", "/v1/public/photos/shares/../../../"]) {
        const r = raw(method, `${way}${inside}${end}`, headers);
        say(r.status === 404 && /not_found/.test(r.body), `${who}, ${method} ${way}internal/…${end} → ${r.status}`, r.body.slice(0, 200));
      }
    }
    const r = raw("POST", "/v1/internal/tenants/ten_00000000000000000000000000/media-jobs:claim", headers);
    say(r.status === 404, `${who}, POST /v1/internal/tenants/ten_00000000000000000000000000/media-jobs:claim → ${r.status}`, r.body.slice(0, 200));
  }
}

const only = process.argv[2] ?? "";
for (const [name, run] of Object.entries({ ...(outside ? {} : signedIn), closed })) {
  if (!name.includes(only)) continue;
  group = name;
  await run().catch((err) => say(false, "stopped", err.message));
}
if (!outside && "no session".includes(only)) {
  group = "no session";
  for (const path of ["/uploads", "/camera-folders", `/uploads/${GHOST}`]) await expect(401, "GET", path, undefined, () => true, { token: undefined });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
