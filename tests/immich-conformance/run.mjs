#!/usr/bin/env node
// Immich conformance (PX-21): a black-box run against a stage virtual
// server, checking every PX4 endpoint's response against the JSON schemas of
// the pinned Immich release (schemas/immich-px4.json, from the v4.0.1 spec).
//
// Immich's own e2e suite cannot run against PixelRoll: it resets Immich's
// Postgres database directly and signs up an admin. This lane checks the same
// thing, the wire contract the app reads, from the outside.
//
//   API_URL=https://pixelroll-api-edge-stage.cookpool.workers.dev \
//   node tests/immich-conformance/run.mjs
//
// It signs in a stage test user by emailed code (stage returns codes inline),
// sets up photos and a virtual server for that user's workspace, creates an
// app password, signs the "app" in at the server's address, and walks the PX4
// subset. Writes a JSON report (REPORT_PATH) and exits 1 on any failure.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "./validate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(HERE, "schemas", file), "utf8"));
const { schemas: base, version } = read("immich-px4.json");
const schemas = { ...base, ...read("immich-pxi.json").schemas };
const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
const REPORT = process.env.REPORT_PATH ?? "immich-conformance.json";
if (!API) {
  console.error("API_URL is required");
  process.exit(2);
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✓" : "✕"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function api(method, p, { token, body, headers } = {}) {
  const h = { ...(headers ?? {}) };
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined && !(body instanceof FormData)) h["content-type"] = "application/json";
  const res = await fetch(`${API}${p}`, { method, headers: h, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

function conforms(name, schema, value) {
  const problems = validate(schemas, { $ref: `#/components/schemas/${schema}` }, value);
  check(`${name} matches ${schema}`, problems.length === 0, problems.slice(0, 5).join("; "));
}

async function main() {
  // 1. A stage session for the test user.
  const start = await api("POST", "/v1/auth/login/start", { body: { email: EMAIL } });
  const code = start.json?.data?.delivery?.code;
  if (!code) throw new Error(`stage did not return a login code (status ${start.status}); conformance runs on stage only`);
  const done = await api("POST", "/v1/auth/login/complete", { body: { challengeId: start.json.data.challengeId, code } });
  const token = done.json?.data?.accessToken ?? done.json?.data?.token ?? done.json?.data?.session?.token;
  if (!token) throw new Error("sign-in did not return a session");
  const orgs = await api("GET", "/v1/organizations", { token });
  const org = orgs.json?.data?.organizations?.[0]?.id;
  if (!org) throw new Error("the test user has no workspace");

  // 2. Photos and a virtual server for that workspace.
  await api("POST", `/v1/organizations/${org}/photos/tenants`, { token });
  let servers = (await api("GET", `/v1/organizations/${org}/immich-servers`, { token })).json?.data ?? [];
  if (servers.length === 0) {
    const slug = `conformance-${org.slice(4, 12)}`;
    const made = await api("POST", `/v1/organizations/${org}/immich-servers`, { token, body: { name: "Conformance", slug } });
    if (made.status !== 201) throw new Error(`could not create a server: ${made.text}`);
    servers = [made.json.data];
  }
  const server = servers[0];
  // As the app finds it: without this answer it calls the address with no `/api`.
  const wellKnown = await fetch(`${server.url}/.well-known/immich`);
  const said = wellKnown.ok ? String((await wellKnown.json())?.api?.endpoint ?? "") : "";
  const endpoint = said.startsWith("/") ? server.url + said : said || server.url;
  check("the app finds the API at the server's address", endpoint === `${server.url}/api`, `${wellKnown.status} ${endpoint}`);
  const base = `${server.url}/api`;
  check("server address is served", (await fetch(`${base}/server/ping`)).ok, base);

  const pw = await api("POST", `/v1/organizations/${org}/immich-servers/${server.id}/app-passwords`, { token, body: { label: "conformance" } });
  const app = async (method, p, opts = {}) => {
    const h = { ...(opts.headers ?? {}) };
    if (opts.token) h.authorization = `Bearer ${opts.token}`;
    if (opts.body !== undefined && !(opts.body instanceof FormData)) h["content-type"] = "application/json";
    const res = await fetch(`${base}${p}`, { method, headers: h, body: opts.body === undefined ? undefined : opts.body instanceof FormData ? opts.body : JSON.stringify(opts.body) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, text, headers: res.headers };
  };

  try {
    // 3. The unauthenticated server group.
    for (const [p, schema] of [
      ["/server/ping", "ServerPingResponse"],
      ["/server/version", "ServerVersionResponseDto"],
      ["/server/features", "ServerFeaturesDto"],
      ["/server/config", "ServerConfigDto"],
      ["/server/media-types", "ServerMediaTypesResponseDto"],
      ["/server/about", "ServerAboutResponseDto"],
      ["/public/config", "PublicConfigDto"],
    ]) {
      const r = await app("GET", p);
      check(`GET ${p} answers 200`, r.status === 200, String(r.status));
      if (r.json) conforms(`GET ${p}`, schema, r.json);
    }
    const features = (await app("GET", "/server/features")).json;
    check("smart search is off (PXI)", features?.smartSearch === false, JSON.stringify(features));
    const about = (await app("GET", "/server/about")).json;
    check("server/about names the source (AGPL-3.0, PXO-1)", typeof about?.sourceUrl === "string" && about.sourceUrl.startsWith("https://"), JSON.stringify(about));
    const v = (await app("GET", "/server/version")).json;
    check(`reports the pinned version ${version}`, v && `v${v.major}.${v.minor}.${v.patch}` === version, JSON.stringify(v));

    // 4. Sign-in.
    const bad = await app("POST", "/auth/login", { body: { email: pw.json.data.email, password: "not-the-password" } });
    check("a wrong password is refused with 401", bad.status === 401, String(bad.status));
    const login = await app("POST", "/auth/login", { body: { email: pw.json.data.email, password: pw.json.data.password } });
    check("POST /auth/login answers 201", login.status === 201, String(login.status));
    conforms("POST /auth/login", "LoginResponseDto", login.json);
    const t = login.json?.accessToken;

    for (const [method, p, schema, okStatus] of [
      ["POST", "/auth/validateToken", "ValidateAccessTokenResponseDto", 200],
      ["GET", "/auth/status", "AuthStatusResponseDto", 200],
      ["GET", "/users/me", "UserAdminResponseDto", 200],
      ["GET", "/users/me/preferences", "UserPreferencesResponseDto", 200],
      ["GET", "/server/storage", "ServerStorageResponseDto", 200],
    ]) {
      const r = await app(method, p, { token: t });
      check(`${method} ${p} answers ${okStatus}`, r.status === okStatus, String(r.status));
      if (r.json) conforms(`${method} ${p}`, schema, r.json);
    }
    const oauth = await app("POST", "/oauth/authorize", { body: { redirectUri: "app.immich:///oauth-callback", state: "x" } });
    conforms("POST /oauth/authorize", "OAuthAuthorizeResponseDto", oauth.json);

    // An app of the next major (PXK-13): a warning where it signs in, a sentence after that, and its session stays.
    const next = (p, method = "GET", body) => fetch(`${base}${p}`, { method, headers: { "user-agent": "immich-android/5.0.0", authorization: `Bearer ${t}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    check("an app one major ahead warns when it signs in", (await (await next("/server/version")).json()).major === 3);
    const told = await next("/sync/stream", "POST", { types: ["AssetsV2"] });
    check("and gets a message instead of a sync", told.status === 400 && String((await told.json()).message).includes("version 5"), String(told.status));
    check("and is still signed in", (await next("/users/me")).status === 200);

    // The app's searches: smart search is not built; text in photos answers with a list.
    const smart = await app("POST", "/search/smart", { token: t, body: { query: "beach" } });
    check("POST /search/smart says it is off", smart.status === 400, String(smart.status));
    const text = await app("POST", "/search/metadata", { token: t, body: { ocr: "total", personIds: [], visibility: "timeline", page: 1, size: 1000 } });
    check("POST /search/metadata answers 200 for text in photos", text.status === 200, String(text.status));
    conforms("POST /search/metadata", "SearchResponseDto", text.json);

    // People: a list, empty until a model finds faces.
    const people = await app("GET", "/people", { token: t });
    check("GET /people answers 200", people.status === 200, String(people.status));
    conforms("GET /people", "PeopleResponseDto", people.json);

    // 5. Timeline, bulk-upload-check and the sync stream.
    const buckets = await app("GET", "/timeline/buckets", { token: t });
    check("GET /timeline/buckets answers 200", buckets.status === 200, String(buckets.status));
    for (const b of buckets.json ?? []) conforms("a time bucket", "TimeBucketsResponseDto", b);
    const bulk = await app("POST", "/assets/bulk-upload-check", { token: t, body: { assets: [{ id: "x", checksum: Buffer.alloc(20, 7).toString("base64") }] } });
    conforms("POST /assets/bulk-upload-check", "AssetBulkUploadCheckResponseDto", bulk.json);

    const stream = await app("POST", "/sync/stream", { token: t, body: { types: ["AuthUsersV2", "UsersV1", "AssetsV2", "AssetExifsV1", "PeopleV1", "AssetFacesV3"], reset: true } });
    check("POST /sync/stream answers JSON lines", stream.status === 200 && stream.headers.get("content-type") === "application/jsonlines+json", `${stream.status} ${stream.headers.get("content-type")}`);
    const lines = stream.text.trim().split("\n").map((l) => JSON.parse(l));
    check("the stream ends with SyncCompleteV1", lines.at(-1)?.type === "SyncCompleteV1");
    const shapeOf = { AuthUserV2: "SyncAuthUserV2", UserV1: "SyncUserV1", AssetV2: "SyncAssetV2", AssetExifV1: "SyncAssetExifV1", AssetDeleteV1: "SyncAssetDeleteV1", PersonV1: "SyncPersonV1", PersonDeleteV1: "SyncPersonDeleteV1", AssetFaceV3: "SyncAssetFaceV3", AssetFaceDeleteV1: "SyncAssetFaceDeleteV1" };
    for (const l of lines) {
      if (shapeOf[l.type]) conforms(`sync ${l.type}`, shapeOf[l.type], l.data);
      check(`sync ${l.type} carries an ack`, typeof l.ack === "string" && l.ack !== "");
    }
    const ack = await app("POST", "/sync/ack", { token: t, body: { acks: lines.map((l) => l.ack) } });
    check("POST /sync/ack answers 204", ack.status === 204, String(ack.status));

    // 6. A second server beside it (PXK1): neither's session opens the other,
    // pausing one leaves the other going, and deleting it leaves the photos.
    const two = await api("POST", `/v1/organizations/${org}/immich-servers`, { token, body: { name: "Conformance two", slug: `conformance-two-${org.slice(4, 12)}` } });
    check("a second server is created", two.status === 201, `${two.status} ${two.json?.error?.code ?? ""}`);
    if (two.status === 201) {
      const second = `${two.json.data.url}/api`;
      const at = async (p, h = {}) => (await fetch(`${second}${p}`, { headers: h })).status;
      const act = (what, method = "POST") => api(method, `/v1/organizations/${org}/immich-servers/${two.json.data.id}${what}`, { token });
      try {
        check("the second server answers", (await at("/server/ping")) === 200);
        check("the first server's session is refused there", (await at("/users/me", { authorization: `Bearer ${t}` })) === 401);
        await act(":pause");
        check("paused, it answers 503", (await at("/server/ping")) === 503);
        check("the first goes on", (await app("GET", "/users/me", { token: t })).status === 200);
        await act(":resume");
        check("resumed, it answers again", (await at("/server/ping")) === 200);
      } finally {
        const count = async () => (await api("GET", `/v1/organizations/${org}/photos/statistics`, { token })).json?.data?.timeline?.total;
        const before = await count();
        const gone = await act("", "DELETE");
        check("it is deleted", gone.status === 200, String(gone.status));
        check("deleted, it is not found", (await at("/server/ping")) === 404);
        check("no photo went with it", before !== undefined && before === (await count()), String(before));
      }
    }
    const key = await app("POST", "/api-keys", { token: t, body: { name: "conformance", permissions: ["user.read"] } });
    check("an API key is made", key.status === 201, String(key.status));
    const byKey = (p) => app("GET", p, { headers: { "x-api-key": key.json?.secret ?? "" } });
    check("it does what it may", (await byKey("/users/me")).status === 200);
    check("and nothing else", (await byKey("/timeline/buckets")).status === 403);
    await app("DELETE", `/api-keys/${key.json?.id}`, { token: t });
    check("deleted, it opens nothing", (await byKey("/users/me")).status === 401);

    // 7. Out.
    // As the app itself does: known by its cookie, and links at the address it builds from the server's config.
    const mine = async (method, p, body) => app(method, p, { headers: { cookie: `immich_access_token=${t}` }, ...(body ? { body } : {}) });
    check("the app's cookie is enough", (await mine("GET", "/users/me")).status === 200);
    check("a widget's address is enough", (await app("GET", `/albums?sessionKey=${t}`)).status === 200);
    const album = await mine("POST", "/albums", { albumName: "conformance" });
    try {
      const link = await mine("POST", "/shared-links", { type: "ALBUM", albumId: album.json?.id });
      const { externalDomain } = (await app("GET", "/server/config")).json ?? {};
      const at = `${externalDomain || new URL(server.url).origin}/share/${link.json?.key}`;
      const page = await fetch(at);
      check("a shared link opens at the address the app gives", link.status === 201 && page.status === 200 && (await page.text()).includes("conformance"), `${link.status} ${page.status}`);
      if (link.json?.id) await mine("DELETE", `/shared-links/${link.json.id}`);
    } finally {
      if (album.json?.id) await mine("DELETE", `/albums/${album.json.id}`);
    }
    const out = await app("POST", "/auth/logout", { token: t });
    conforms("POST /auth/logout", "LogoutResponseDto", out.json);
    check("the token is dead after logout", (await app("POST", "/auth/validateToken", { token: t })).status === 401);
  } finally {
    if (pw.json?.data?.id) await api("DELETE", `/v1/organizations/${org}/immich-servers/${server.id}/app-passwords/${pw.json.data.id}`, { token });
  }
}

main()
  .catch((err) => check("conformance run", false, String(err?.message ?? err)))
  .finally(() => {
    const failed = results.filter((r) => !r.ok);
    fs.writeFileSync(REPORT, JSON.stringify({ version, api: API, at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results }, null, 2));
    console.log(`\n${results.length - failed.length} passed, ${failed.length} failed (Immich ${version})`);
    process.exit(failed.length ? 1 : 0);
  });
