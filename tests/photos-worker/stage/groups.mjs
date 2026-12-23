#!/usr/bin/env node
// Every group of the native photos API on stage (photos-api PXA3's "done
// when"), as one signed-in person and as a shared link's visitor.
//
//   API_URL=https://… node tests/photos-worker/stage/groups.mjs [only-groups-with-this]
//
// Signs in the stage test user the Immich conformance run uses (stage gives
// login codes inline). No storage is connected there, so nothing is uploaded:
// what needs a photo is checked for its refusal here, and in full by
// src/*.test.ts. Leaves nothing behind. Exits 1 when a check fails.

const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
if (!API) {
  console.error("API_URL is required");
  process.exit(2);
}

async function call(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${API}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, json: await res.json().catch(() => null), headers: res.headers };
}

const start = await call("POST", "/v1/auth/login/start", { body: { email: EMAIL } });
const code = start.json?.data?.delivery?.code;
if (!code) throw new Error(`no login code came back (status ${start.status}): this runs on stage only`);
const done = await call("POST", "/v1/auth/login/complete", { body: { challengeId: start.json.data.challengeId, code } });
const token = done.json?.data?.accessToken ?? done.json?.data?.token ?? done.json?.data?.session?.token;
const org = (await call("GET", "/v1/organizations", { token })).json?.data?.organizations?.[0]?.id;
if (!token || !org) throw new Error("the test user has no session or no workspace");

const P = `/v1/organizations/${org}/photos`;
let failed = 0;
let group = "";
/** Answers the response's data; checks its status (and error code), and what else it is given. */
async function expect(status, method, path, body, check = () => true, opts = {}) {
  const [want, errorCode] = Array.isArray(status) ? status : [status];
  const r = await call(method, path.startsWith("/v1/") ? path : `${P}${path}`, { token, body, ...opts });
  const data = r.json?.data;
  let ok = r.status === want && (errorCode === undefined || r.json?.error?.code === errorCode);
  try {
    ok &&= Boolean(check(data, r));
  } catch {
    ok = false;
  }
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✕"} ${group}: ${method} ${path.replace(/shares\/[^/:?]+/, "shares/…")} → ${r.status}${ok ? "" : ` ${JSON.stringify(r.json).slice(0, 400)}`}`);
  return data;
}
const NOBODY = { token: undefined };
const GHOST = `ast_${"0".repeat(26)}`;
const list = (d) => Array.isArray(d);
const mark = `stage check ${Date.now().toString(36)}`;

const groups = {
  async libraries() {
    const { libraries } = await expect(200, "GET", "/tenants/current", undefined, (d) => d.libraries.length > 0);
    this.lib = libraries[0].id;
    await expect(200, "GET", `/libraries/${this.lib}/members`, undefined, (d) => d.some((m) => m.role === "owner"));
    await expect(200, "GET", `/libraries/${this.lib}/buckets`, undefined, list);
    await expect([404, "not_found"], "GET", `/libraries/lib_${"0".repeat(26)}/buckets`);
    await expect([404, "asset_not_found"], "GET", `/assets/${GHOST}`);
    await expect(200, "GET", "/jobs", undefined, (d) => d.pipeline.failed >= 0);
  },
  async timeline() {
    await expect(200, "GET", "/timeline/buckets", undefined, list);
    await expect(200, "GET", "/timeline/buckets/2023-05?partners=true", undefined, list);
    await expect([400, "validation_failed"], "GET", "/timeline/buckets?visibility=nope");
  },
  async albums() {
    const album = await expect(201, "POST", "/albums", { name: mark }, (d) => d.role === "owner" && d.assetCount === 0);
    try {
      await expect(200, "GET", "/albums", undefined, (d) => d.some((a) => a.id === album.id));
      await expect(200, "PATCH", `/albums/${album.id}`, { description: "x", order: "asc" }, (d) => d.order === "asc");
      await expect(200, "POST", `/albums/${album.id}/assets`, { assetIds: [GHOST] }, (d) => d.refused.length === 1);
      const said = await expect(201, "POST", `/albums/${album.id}/activities`, { kind: "comment", text: "hello" }, (d) => d.text === "hello");
      await expect(200, "GET", `/albums/${album.id}/activities:count`, undefined, (d) => d.comments === 1);
      await expect(200, "DELETE", `/albums/${album.id}/activities/${said.id}`);
      await links(album.id);
    } finally {
      await expect(200, "DELETE", `/albums/${album.id}`);
    }
    await expect([404, "not_found"], "GET", `/albums/${album.id}`);
  },
  async partners() {
    await expect(200, "GET", "/partners", undefined, (d) => list(d.sharedWith) && list(d.sharedBy));
    await expect([404, "not_found"], "PUT", "/partners/usr_nobody");
  },
  async tags() {
    const tag = await expect(201, "POST", "/tags", { name: `${mark}/deep`, color: "#336699" }, (d) => d.color === "#336699");
    await expect(200, "PATCH", `/tags/${tag.id}`, { name: `${mark}/deeper` }, (d) => d.name.endsWith("deeper"));
    await expect(200, "GET", "/tags", undefined, (d) => d.some((t) => t.id === tag.id));
    await expect(200, "POST", "/tags:assign", { tagIds: [tag.id], assetIds: [GHOST] }, (d) => d.refused.length === 1);
    await expect(200, "GET", `/timeline/buckets?tag=${encodeURIComponent(mark)}`, undefined, (d) => d.length === 0);
    await expect(200, "DELETE", `/tags/${tag.id}`);
  },
  async stacks() {
    await expect(200, "GET", "/stacks", undefined, list);
    await expect([404, "asset_not_found"], "POST", "/stacks", { assetIds: [GHOST, `ast_${"0".repeat(25)}1`] });
  },
  async memories() {
    await expect(200, "GET", "/memories?date=2024-02-29", undefined, list);
    await expect(200, "GET", "/memories:saved", undefined, list);
    await expect(200, "PATCH", "/memories/1999-01-01", { seen: true }, (d) => d.seen === true);
    await expect(200, "PATCH", "/memories/1999-01-01", { seen: false, saved: false, hidden: false }, (d) => d.seen === false);
  },
  async search() {
    await expect(200, "POST", "/search", { query: "temple kathmandu canon", rating: 3, tag: "a", city: "Lisbon", box: undefined, notInAlbum: true, collapseStacks: true }, list);
    await expect(200, "POST", "/search", { trashed: true, by: "addedAt" }, list);
    await expect([400, "validation_failed"], "POST", "/search", { rating: 9 });
    for (const field of ["make", "model", "lensModel", "city", "state", "country"]) await expect(200, "GET", `/search/suggestions?field=${field}&prefix=a`, undefined, list);
    await expect(200, "GET", "/statistics", undefined, (d) => d.timeline.total >= 0 && d.albums.owned >= 0);
    await expect([409, "feature_off"], "POST", "/search/smart", {});
  },
  async map() {
    await expect(200, "GET", "/map/markers?box=170,-50,-170,50", undefined, list);
    await expect(200, "GET", "/map/clusters?zoom=4", undefined, list);
    await expect(200, "GET", "/places", undefined, list);
    await expect(200, "GET", "/places?country=NP", undefined, list);
  },
  async trash() {
    await expect(200, "GET", "/trash", undefined, list);
    for (const act of ["trash", "restore", "delete"]) await expect(200, "POST", `/assets:${act}`, { assetIds: [GHOST] }, (d) => d.changed.length === 0 && d.refused.length === 1);
    await expect(200, "POST", "/assets:update", { assetIds: [GHOST], favourite: true }, (d) => d.refused.length === 1);
  },
  async downloads() {
    await expect(200, "POST", "/downloads:plan", { assetIds: [GHOST] }, (d) => d.archives.length === 0);
    await expect([404, "asset_not_found"], "POST", "/downloads:archive", { assetIds: [GHOST] });
  },
  async folders() {
    const { libraries } = (await call("GET", `${P}/tenants/current`, { token })).json.data;
    await expect(200, "GET", `/libraries/${libraries[0].id}/folders?path=`, undefined, (d) => list(d.folders));
  },
  async changes() {
    const { cursor } = await expect(200, "GET", "/changes?since=now", undefined, (d) => /^\d+$/.test(d.cursor) && d.changes.length === 0);
    const tag = await expect(201, "POST", "/tags", { name: `${mark} feed` });
    const page = await expect(200, "GET", `/changes?since=${cursor}`, undefined, (d) => d.changes.some((c) => c.kind === "tag" && c.op === "upsert" && c.id === tag.id));
    await expect(200, "DELETE", `/tags/${tag.id}`);
    await expect(200, "GET", `/changes?since=${page.cursor}`, undefined, (d) => d.changes.some((c) => c.kind === "tag" && c.op === "delete" && c.id === tag.id));
    await expect(200, "POST", "/changes:ack", { device: "stage-check", cursor: page.cursor }, (d) => d.cursor === page.cursor);
    await expect(200, "GET", "/changes?device=stage-check", undefined, (d) => d.reset === false && d.changes.length > 0);
    await expect(200, "DELETE", "/cursors?device=stage-check");
  },
};

/** A link to an album, and a visitor with it: no session, a password, an end. */
async function links(albumId) {
  const link = await expect(201, "POST", "/shared-links", { albumId, password: "open sesame" }, (d) => d.key.length > 40 && d.hasPassword);
  const visit = `/v1/public/photos/shares/${link.key}`;
  await expect([401, "share_password_required"], "GET", visit, undefined, undefined, NOBODY);
  await expect([401, "share_password_wrong"], "POST", `${visit}:unlock`, { password: "guess" }, undefined, NOBODY);
  const { pass } = await expect(200, "POST", `${visit}:unlock`, { password: "open sesame" }, (d) => d.pass, NOBODY);
  await expect(200, "GET", visit, undefined, (d, r) => d.title === mark && r.headers.get("x-robots-tag")?.includes("noindex"), { ...NOBODY, headers: { "x-share-pass": pass } });
  const withPass = { ...NOBODY, headers: { "x-share-pass": pass } };
  await expect([404, "asset_not_found"], "GET", `${visit}/assets/${GHOST}/original`, undefined, undefined, withPass);
  // The pass is for a header; an address has a ticket for one file, and only someone with the pass gets one.
  await expect([401, "share_password_required"], "GET", `${visit}?pass=${pass}`, undefined, undefined, NOBODY);
  await expect([401, "share_password_required"], "POST", `${visit}:tickets`, { archives: [1] }, undefined, NOBODY);
  await expect(200, "POST", `${visit}:tickets`, { files: [{ assetId: GHOST, part: "preview" }] }, (d) => d.files.length === 0 && d.refused.length === 1, withPass);
  await expect(200, "GET", "/shared-links", undefined, (d) => d.some((l) => l.id === link.id) && !JSON.stringify(d).includes(link.key));
  const again = await expect(200, "POST", `/shared-links/${link.id}:renew`, undefined, (d) => d.key !== link.key);
  await expect([404, "not_found"], "GET", visit, undefined, undefined, NOBODY);
  await expect(200, "DELETE", `/shared-links/${link.id}`);
  await expect([404, "not_found"], "GET", `/v1/public/photos/shares/${again.key}`, undefined, undefined, NOBODY);
}

await call("POST", `${P}/tenants`, { token });
for (const [name, run] of Object.entries(groups)) {
  if (!name.includes(process.argv[2] ?? "")) continue;
  group = name;
  await run.call({}).catch((err) => {
    failed++;
    console.log(`✕ ${name}: ${err.message}`);
  });
}
// Nothing here is open to someone without a session.
group = "no session";
for (const path of ["/albums", "/search", "/changes?since=0", "/trash", "/shared-links"]) await expect(401, "GET", path, undefined, undefined, NOBODY);
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
