import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { readSha1Digest, uploadLimit } from "@saas/contracts/resumable";
import type { AppUser } from "./auth.js";
import { signedIn } from "./groups.js";
import { immichError, immichJson } from "./http.js";
import { nativeFetch, uploadLibrary } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

// Immich's resumable uploads (its `/uploads` group, new in v4.0.0, its pull
// request 22385), which are the IETF draft with Immich's own words for what a file is.
// The native API speaks the draft (photos-worker's resumable-draft.ts); here its
// words are translated, and the bytes pass through as they come.
//
//   OPTIONS /uploads        what may be sent
//   POST    /uploads        starts one, with as much of the file as there is
//   HEAD    /uploads/{id}   how far it is (GET too)
//   PATCH   /uploads/{id}   goes on
//   DELETE  /uploads/{id}   gives up
//
// Two things differ from Immich's own server. A Worker cannot send the interim
// 104 answer, so a client that wants to be able to go on starts with
// `Upload-Complete: ?0`. And `max-append-size` is real here: Cloudflare refuses a
// request over 100 MB, so a client has to send a large file in several.

const LOCATION_RE = /\/uploads\/(ups_[0-9A-Z]{26})$/;
// The kinds of value a structured field can have (RFC 9651 §4.2), as far as Immich uses them.
const KEY_RE = /^([a-z*][a-z0-9_.*-]*)/;
const DISPLAY_RE = /^%"((?:[^"%\u007f-\uffff]|%[0-9a-f]{2})*)"/;
const STRING_RE = /^"((?:[^"\\]|\\["\\])*)"/;
const BOOLEAN_RE = /^\?([01])/;
const TOKEN_RE = /^([A-Za-z*][\w!#$%&'*+.^`|~:/-]*)/;
const DRAFT = ["upload-complete", "upload-offset", "upload-length", "upload-draft-interop-version", "content-type", "content-encoding", "content-length"];
/** What the draft says in an answer, and may be passed on as it is. */
const SAID = ["upload-complete", "upload-offset", "upload-length", "upload-limit", "cache-control", "retry-after"];

export type AssetData = Record<string, string | boolean>;

/**
 * The dictionary in `x-immich-asset-data` (RFC 9651): strings, display strings,
 * tokens, booleans, bare keys. Null when it is not one.
 */
export function readAssetData(v: string | null): AssetData | null {
  const out: AssetData = {};
  let rest = (v ?? "").trim();
  if (!rest) return null;
  while (rest) {
    const key = KEY_RE.exec(rest);
    if (!key) return null;
    rest = rest.slice(key[0].length);
    let value: string | boolean = true;
    if (rest.startsWith("=")) {
      rest = rest.slice(1);
      const m = DISPLAY_RE.exec(rest) ?? STRING_RE.exec(rest) ?? BOOLEAN_RE.exec(rest) ?? TOKEN_RE.exec(rest);
      if (!m) return null;
      if (m[0].startsWith("%")) {
        try {
          value = decodeURIComponent(m[1]!);
        } catch {
          return null;
        }
      } else if (m[0].startsWith('"')) value = m[1]!.replace(/\\(["\\])/g, "$1");
      else if (m[0].startsWith("?")) value = m[1] === "1";
      else value = m[1]!;
      rest = rest.slice(m[0].length);
    }
    // Parameters of a member say nothing here.
    rest = rest.replace(/^(?:;\s*[a-z*][^,;"]*(?:"(?:[^"\\]|\\.)*")?)*/, "").trimStart();
    out[key[1]!] = value;
    if (!rest) break;
    if (!rest.startsWith(",")) return null;
    rest = rest.slice(1).trimStart();
    if (!rest) return null;
  }
  return out;
}

/** A file's description in the native API's headers; a refusal when Immich would refuse it. */
export function describe(data: AssetData | null, digest: string | null): Headers | Response {
  const text = (k: string) => (typeof data?.[k] === "string" ? (data[k] as string) : null);
  if (!data) return immichError(400, "Invalid x-immich-asset-data header");
  const [name, created, modified] = [text("filename"), text("file-created-at"), text("file-modified-at")];
  if (!name || !created || !modified || !Number.isFinite(Date.parse(created)) || !Number.isFinite(Date.parse(modified))) return immichError(400, "x-immich-asset-data needs filename, file-created-at and file-modified-at");
  if (!digest) return immichError(400, "Invalid repr-digest header");
  const h = new Headers({ "x-pixelroll-filename": encodeURIComponent(name), "x-pixelroll-taken-at": created, "content-type": "application/octet-stream" });
  if (data["is-favorite"] === true) h.set("x-pixelroll-favourite", "true");
  const visibility = text("visibility");
  if (visibility === "archive" || visibility === "locked") h.set("x-pixelroll-visibility", visibility);
  const video = text("live-photo-video-id");
  if (video) {
    const id = fromImmichId(video, "ast");
    if (!id) return immichError(400, "live-photo-video-id is not an id");
    h.set("x-pixelroll-live-video", id);
  }
  const cloud = text("icloud-id");
  if (cloud) h.set("x-pixelroll-device-asset-id", encodeURIComponent(cloud));
  return h;
}

/** The native answer, in Immich's words. */
async function translated(r: ServerRequest, res: Response): Promise<Response> {
  const headers: Record<string, string> = {};
  for (const n of SAID) {
    const v = res.headers.get(n);
    if (v !== null) headers[n] = v;
  }
  const at = LOCATION_RE.exec(res.headers.get("location") ?? "")?.[1];
  // Where this server is, which may be under `/s/<slug>`.
  if (at) headers.location = `${r.url.pathname.slice(0, r.url.pathname.indexOf("/api/"))}/api/uploads/${toImmichId(at)}`;
  if (res.status === 204 || !res.body) return new Response(null, { status: res.status, headers });
  // The draft's own problems are the same everywhere.
  if (res.headers.get("content-type")?.startsWith("application/problem+json")) return new Response(res.body, { status: res.status, headers: { ...headers, "content-type": "application/problem+json; charset=utf-8" } });
  const b = (await res.json().catch(() => null)) as { data?: { asset?: { id: string }; duplicate?: boolean }; error?: { code?: string; message?: string } } | null;
  if (res.ok && b?.data?.asset) return immichJson({ id: toImmichId(b.data.asset.id), status: b.data.duplicate ? "duplicate" : "created" }, 200, headers);
  const code = b?.error?.code;
  if (code === "checksum_mismatch") return immichError(400, "File on server does not match provided checksum", headers);
  if (code === "unsupported_media_type" && r.request.method === "POST") return immichError(400, "Unsupported file type", headers);
  if (code === "quota_exceeded") return immichError(400, "Quota has been exceeded!", headers);
  if (code === "no_connections") return immichError(400, "This server has no storage yet. Ask its owner to add storage in PixelRoll.", headers);
  return immichError(res.status, b?.error?.message ?? "The upload failed", headers);
}

on("OPTIONS", "/uploads", () => new Response(null, { status: 200, headers: { "accept-patch": "application/partial-upload", "upload-limit": uploadLimit() } }));

on(
  "POST",
  "/uploads",
  signedIn(async (r, u) => {
    const h = r.request.headers;
    const digest = h.get("repr-digest");
    const about = describe(readAssetData(h.get("x-immich-asset-data")), readSha1Digest(digest));
    if (about instanceof Response) return about;
    const lib = await uploadLibrary(r, u);
    if (!lib) return immichError(403, "You can look at the photos on this server, but not add to them");
    for (const n of DRAFT) if (n !== "content-type" && h.has(n)) about.set(n, h.get(n)!);
    about.set("repr-digest", digest!);
    // Without Upload-Complete it is a whole file, sent the plain way.
    return translated(r, await nativeFetch(r, u, `/photos/libraries/${lib}/assets`, { method: "POST", headers: about, body: r.request.body, duplex: "half" } as RequestInit));
  }),
);

async function one(r: ServerRequest, u: AppUser): Promise<Response> {
  const id = fromImmichId(r.params.id!, "ups");
  if (!id) return immichError(404, "Asset not found");
  const { method } = r.request;
  const path = `/photos/uploads/${id}`;
  if (method === "DELETE") {
    const res = await nativeFetch(r, u, path, { method });
    if (res.ok) return new Response(null, { status: 204 });
    return res.status === 409 ? immichError(400, "Upload is already complete") : translated(r, res);
  }
  if (method === "PATCH") {
    const headers = new Headers();
    for (const n of DRAFT) if (r.request.headers.has(n)) headers.set(n, r.request.headers.get(n)!);
    return translated(r, await nativeFetch(r, u, path, { method, headers, body: r.request.body, duplex: "half" } as RequestInit));
  }
  return translated(r, await nativeFetch(r, u, path, { method: "HEAD" }));
}

for (const method of ["GET", "PATCH", "DELETE"]) on(method, "/uploads/{id}", signedIn(one));
