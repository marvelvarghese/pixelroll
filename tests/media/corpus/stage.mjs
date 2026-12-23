#!/usr/bin/env node
// The corpus through a deployed photos-worker (docs/runbook.md): every file is
// sent to `assets:inspect`, which reads it and makes its thumbnail with the
// real Images and Media Transformations bindings, and stores nothing.
//
//   API_URL=https://… CORPUS_DIR=… node stage.mjs [only-names-with-this]
//
// Signs in a stage test user by emailed code (stage returns codes inline).
// Writes $CORPUS_DIR/stage.json and a contact sheet, stage.html, and exits 1
// when a file does not get what it should.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const DIR = process.env.CORPUS_DIR ?? "";
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
if (!API || !DIR) {
  console.error("API_URL and CORPUS_DIR are required");
  process.exit(2);
}

async function api(method, p, { token, body, headers } = {}) {
  const res = await fetch(`${API}${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(headers ?? { "content-type": "application/json" }) }, body: body instanceof Uint8Array ? body : body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function signIn() {
  const start = await api("POST", "/v1/auth/login/start", { body: { email: EMAIL } });
  const code = start.json?.data?.delivery?.code;
  if (!code) throw new Error(`no login code came back (status ${start.status}): this runs on stage only`);
  const done = await api("POST", "/v1/auth/login/complete", { body: { challengeId: start.json.data.challengeId, code } });
  const token = done.json?.data?.accessToken ?? done.json?.data?.token ?? done.json?.data?.session?.token;
  const orgs = await api("GET", "/v1/organizations", { token });
  const org = orgs.json?.data?.organizations?.[0]?.id;
  if (!token || !org) throw new Error("the test user has no session or no workspace");
  return { token, org };
}

function same(want, got) {
  if (typeof want === "number") return typeof got === "number" && Math.abs(want - got) <= Math.max(1e-4, Math.abs(want) * 0.02);
  if (Array.isArray(want)) return JSON.stringify(want) === JSON.stringify(got);
  if (typeof want === "object" && want) return got && Object.entries(want).every(([k, v]) => same(v, got[k]));
  return want === got;
}

/** What is wrong with an answer; empty when nothing is. */
function problems(row, r) {
  if (r.status !== 200) return [`${r.status} ${r.json?.error?.code} ${JSON.stringify(r.json?.error?.details ?? {})}`];
  const d = r.json.data;
  const out = Object.entries(row.expected).filter(([k, v]) => !same(v, d.metadata?.[k])).map(([k, v]) => `${k}: want ${JSON.stringify(v)}, got ${JSON.stringify(d.metadata?.[k])}`);
  if (d.thumbnail !== (row.thumbnail ?? "ready")) out.push(`thumbnail: ${d.thumbnail} (${d.reason})`);
  for (const m of d.made) {
    // Turned the right way: the picture has the shape the file says it is shown in. Previews in RAW files are cropped a little.
    const [a, b] = [m.width / m.height, d.metadata.width / d.metadata.height];
    if (Math.abs(Math.log(a / b)) > (row.ext ? 0.2 : 0.03)) out.push(`${m.kind}: ${m.width}x${m.height} for ${d.metadata.width}x${d.metadata.height}`);
  }
  return out;
}

const real = JSON.parse(fs.readFileSync(path.join(HERE, "real.json"), "utf8")).map((r) => ({ ...r, file: `${r.sha256.slice(0, 12)}.${r.ext}` }));
const made = JSON.parse(fs.readFileSync(path.join(DIR, "generated.json"), "utf8"));
const rows = [...made, ...real].filter((r) => r.file.includes(process.argv[2] ?? ""));
const { token, org } = await signIn();
const results = [];
const queue = [...rows];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      const started = Date.now();
      const r = await api("POST", `/v1/organizations/${org}/photos/assets:inspect`, { token, body: new Uint8Array(fs.readFileSync(path.join(DIR, row.file))), headers: { "content-type": "application/octet-stream", "x-pixelroll-filename": row.file } }).catch((e) => ({ status: 0, json: { error: { code: String(e) } } }));
      const wrong = problems(row, r);
      results.push({ file: row.file, camera: row.camera, ms: Date.now() - started, wrong, data: r.json?.data ?? null });
      console.log(`${wrong.length ? "✕" : "✓"} ${row.file} ${Date.now() - started}ms ${wrong.join("; ")}`);
    }
  }),
);
results.sort((a, b) => (a.file < b.file ? -1 : 1));
fs.writeFileSync(path.join(DIR, "stage.json"), JSON.stringify({ api: API, at: new Date().toISOString(), results: results.map((r) => ({ ...r, data: r.data && { ...r.data, thumbnailData: undefined } })) }, null, 1));
fs.writeFileSync(path.join(DIR, "stage.html"), `<!doctype html><meta charset=utf-8><style>body{font:12px sans-serif;display:flex;flex-wrap:wrap;gap:8px}figure{margin:0;width:150px}img{max-width:150px;max-height:150px}</style>${results.map((r) => `<figure>${r.data?.thumbnailData ? `<img src="${r.data.thumbnailData}">` : "(icon)"}<figcaption>${r.file} ${r.data?.metadata?.width}×${r.data?.metadata?.height} ${r.camera ?? ""}</figcaption></figure>`).join("")}`);
const bad = results.filter((r) => r.wrong.length);
const thumbs = results.filter((r) => r.data?.thumbnail === "ready").length;
console.log(`\n${results.length} files, ${thumbs} with a thumbnail, ${bad.length} not as expected`);
process.exit(bad.length ? 1 : 0);
