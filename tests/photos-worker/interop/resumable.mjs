// A client of the resumable-upload draft that shares no code with PixelRoll
// (draft-ietf-httpbis-resumable-upload-16, interop version 11), run against a
// server from outside: the native API, or Immich's `/api/uploads` as an Immich
// client would use it. It cuts its own connection, comes back, and lies.
//
//   API_URL=https://… TOKEN=… ORG=org_… LIBRARY=lib_… node resumable.mjs [--size-mb 120]
//   IMMICH_URL=https://<server> IMMICH_KEY=…          node resumable.mjs [--size-mb 120]
//
// The file is made here and is a new one each time; the photo it becomes stays.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { pathToFileURL } from "node:url";

const VERSION = "11";

/** One request, its body in pieces; `cutAfter` drops the connection after that many bytes. */
export function send(url, { method = "GET", headers = {}, body = null, cutAfter = null }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const all = { "upload-draft-interop-version": VERSION, ...headers, ...(body ? { "content-length": String(body.byteLength) } : {}) };
    const req = (u.protocol === "https:" ? https : http).request(u, { method, headers: all }, (res) => {
      const got = [];
      res.on("data", (b) => got.push(b));
      res.on("end", () => {
        const text = Buffer.concat(got).toString();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Not every answer has a body.
        }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
      res.on("error", reject);
    });
    req.on("error", (err) => (cutAfter === null ? reject(err) : resolve({ status: 0, headers: {}, json: null, text: "" })));
    if (!body) return void req.end();
    const until = cutAfter ?? body.byteLength;
    let at = 0;
    const more = () => {
      while (at < until) {
        const end = Math.min(until, at + 256 * 1024);
        const room = req.write(body.subarray(at, end));
        at = end;
        if (!room) return void req.once("drain", more);
      }
      if (cutAfter === null) req.end();
      // What was written is given time to leave before the line goes dead.
      else setTimeout(() => req.destroy(), 300);
    };
    more();
  });
}

/** What to say about a file: to the native API, or to Immich's. */
export const dialects = {
  native: ({ api, token, org, library }) => ({
    options: null,
    create: `${api}/v1/organizations/${org}/photos/libraries/${library}/assets`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    about: (digest) => ({ "content-type": "video/quicktime", "x-pixelroll-filename": "interop.mov", "repr-digest": digest }),
    done: (r) => ({ id: r.json?.data?.asset?.id, duplicate: r.json?.data?.duplicate }),
  }),
  immich: ({ server, key }) => ({
    options: `${server}/api/uploads`,
    create: `${server}/api/uploads`,
    headers: { "x-api-key": key },
    about: (digest) => ({ "x-immich-asset-data": 'filename="interop.mov", device-asset-id="interop", device-id="interop", file-created-at="2026-07-01T10:00:00Z", file-modified-at="2026-07-01T10:00:00Z", is-favorite=?0', "repr-digest": digest }),
    done: (r) => ({ id: r.json?.id, duplicate: r.json?.status === "duplicate" }),
  }),
};

export async function interop(d, sizeBytes, log = () => undefined) {
  const file = randomBytes(sizeBytes);
  const digest = `sha=:${createHash("sha1").update(file).digest("base64")}:`;
  const must = (ok, why, r) => {
    if (!ok) throw new Error(`${why}${r ? `: ${r.status} ${JSON.stringify(r.headers)} ${r.text.slice(0, 300)}` : ""}`);
    log(`ok   ${why}`);
  };
  if (d.options) {
    const r = await send(d.options, { method: "OPTIONS", headers: d.headers });
    must(r.status < 300 && /max-append-size=\d+/.test(r.headers["upload-limit"] ?? "") && r.headers["accept-patch"]?.includes("application/partial-upload"), "OPTIONS says what may be sent", r);
  }
  // Nothing but the description first: the answer names the upload before a byte can be lost.
  const made = await send(d.create, { method: "POST", headers: { ...d.headers, ...d.about(digest), "upload-complete": "?0", "upload-length": String(sizeBytes), "content-length": "0" } });
  must(made.status === 201 && made.headers.location && made.headers["upload-complete"] === "?0", "an empty first request starts an upload", made);
  const url = new URL(made.headers.location, d.create).href;
  const most = Number(/max-append-size=(\d+)/.exec(made.headers["upload-limit"] ?? "")?.[1] ?? Infinity);
  must(Number.isFinite(most), "it says how much one request may hold", made);

  const head = async () => {
    const r = await send(url, { method: "HEAD", headers: d.headers });
    if (r.status !== 204 && r.status !== 200) throw new Error(`HEAD: ${r.status}`);
    return { at: Number(r.headers["upload-offset"]), length: Number(r.headers["upload-length"]), complete: r.headers["upload-complete"], cache: r.headers["cache-control"] };
  };
  const patch = (at, bytes, complete, over = {}) =>
    send(url, { method: "PATCH", headers: { ...d.headers, "content-type": "application/partial-upload", "upload-offset": String(at), "upload-complete": complete ? "?1" : "?0", ...(bytes.byteLength ? {} : { "content-length": "0" }) }, body: bytes.byteLength ? bytes : null, ...over });

  let now = await head();
  must(now.at === 0 && now.length === sizeBytes && now.complete === "?0" && now.cache === "no-store", "HEAD says how far it is");

  const step = Math.min(most, Math.max(1, Math.floor(sizeBytes / 3)));
  await patch(0, file.subarray(0, step), false, { cutAfter: Math.floor(step * 0.7) });
  now = await head();
  must(now.at <= step * 0.7 && now.complete === "?0", `cut off in the middle of a request, it holds ${now.at} of the ${Math.floor(step * 0.7)} bytes sent`);

  const wrong = await patch(now.at + 1, file.subarray(now.at + 1, now.at + 11), false);
  must(wrong.status === 409 && wrong.json?.["expected-offset"] === now.at && wrong.json?.["provided-offset"] === now.at + 1, "a gap is refused with the offset it expects", wrong);
  const odd = await patch(now.at, file.subarray(now.at, now.at + 12_345), false);
  must(odd.status === 204 && Number(odd.headers["upload-offset"]) === now.at + 12_345, "it keeps an odd number of bytes", odd);

  let last;
  for (let at = now.at + 12_345; at < sizeBytes; at += step) last = await patch(at, file.subarray(at, Math.min(sizeBytes, at + step)), at + step >= sizeBytes);
  for (let tries = 0; last.status === 503 && tries < 30; tries++) {
    await new Promise((r) => setTimeout(r, 1000 * Number(last.headers["retry-after"] ?? 5)));
    last = await patch(sizeBytes, file.subarray(sizeBytes), true);
  }
  const { id, duplicate } = d.done(last);
  must(last.status === 200 && last.headers["upload-complete"] === "?1" && id && !duplicate, "the last request answers with the photo", last);
  now = await head();
  must(now.at === sizeBytes && now.complete === "?1", "HEAD says it is complete");
  const again = await send(d.create, { method: "POST", headers: { ...d.headers, ...d.about(digest), "upload-complete": "?0", "upload-length": String(sizeBytes), "content-length": "0" } });
  must(again.status === 200 && d.done(again).id === id && d.done(again).duplicate, "the same file again is not sent", again);

  const other = `sha=:${createHash("sha1").update("other").digest("base64")}:`;
  const lie = await send(d.create, { method: "POST", headers: { ...d.headers, ...d.about(other), "upload-complete": "?1", "upload-length": "1000" }, body: file.subarray(0, 1000) });
  must(lie.status === 400 && lie.headers["upload-complete"] === "?0", "a file that is not what its digest says is refused", lie);
  return { id, sha256: createHash("sha256").update(file).digest("hex") };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { API_URL, TOKEN, ORG, LIBRARY, IMMICH_URL, IMMICH_KEY } = process.env;
  const at = process.argv.indexOf("--size-mb");
  const d = IMMICH_URL ? dialects.immich({ server: IMMICH_URL.replace(/\/$/, ""), key: IMMICH_KEY }) : dialects.native({ api: API_URL, token: TOKEN, org: ORG, library: LIBRARY });
  await interop(d, Number(at > 0 ? process.argv[at + 1] : 120) * 1024 * 1024 + 777, console.log).then(
    ({ id }) => console.log(`done: ${id}`),
    (err) => {
      console.error(`FAIL ${err.message}`);
      process.exitCode = 1;
    },
  );
}
