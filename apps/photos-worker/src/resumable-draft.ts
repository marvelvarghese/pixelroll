import type { UploadedAsset } from "@saas/contracts/photos";
import { lengthProblem, MAX_APPEND_BYTES, offsetProblem, readBoolean, readInteger, readSha1Digest, uploadLimit, type UploadProblem } from "@saas/contracts/resumable";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { ASSETS_RE } from "./library.js";
import { openLibrary, type Opened } from "./open.js";
import { aboutOf, hiddenFile, sameFile } from "./store-asset.js";
import { uploadContent, type SessionStatus } from "./storage-client.js";
import { bring, cancelUpload, complete, openUpload, startUpload, UPLOAD_RE, type Now, type UploadRow } from "./uploads.js";
import { assetViews, type AssetRow } from "./assets.js";

// The resumable-upload draft on the native API (large-uploads design §2; PXU-6),
// for clients that speak it instead of PixelRoll's own steps: another project's
// uploader, a phone's background transfers, the Immich gateway.
//
//   POST  …/photos/libraries/{lib}/assets   with Upload-Complete: starts an upload, with as much of the file as there is
//   HEAD  …/photos/uploads/{ups}            how far it is
//   PATCH …/photos/uploads/{ups}            goes on
//   DELETE is the same as without the draft.
//
// The answer at the end is that of a plain upload: `{asset, duplicate}`.

type Route = [RegExp, string[], (m: RegExpExecArray) => Promise<Response>];

/** Longer than this for a file to be put together and proven, and the client is told to come back. */
const PATIENCE_MS = 90_000;

export function isResumable(request: Request): boolean {
  return request.method === "HEAD" || request.method === "PATCH" || (request.method === "POST" && readBoolean(request.headers.get("upload-complete")) !== null);
}

export function draftRoutes(request: Request, env: Env, actorId: string, requestId: string): Route[] {
  const routes: Record<string, Route> = {
    POST: [ASSETS_RE, ["POST"], (m) => create(request, env, m[1]!, m[2]!, actorId, requestId)],
    HEAD: [UPLOAD_RE, ["HEAD"], (m) => look(env, m[1]!, m[2]!, actorId, requestId)],
    PATCH: [UPLOAD_RE, ["PATCH"], (m) => append(request, env, m[1]!, m[2]!, actorId, requestId)],
  };
  return [routes[request.method]!];
}

const problem = (p: UploadProblem): Response => Response.json(p.body, p.init);
const limits = (row: Pick<UploadRow, "expires_at">) => uploadLimit({ maxAge: (row.expires_at - Date.now()) / 1000 });

/** The same answer, with the draft's fields; null leaves what it says of being complete. */
function saying(res: Response, isComplete: boolean | null, more: Record<string, string> = {}): Response {
  if (isComplete !== null) res.headers.set("upload-complete", isComplete ? "?1" : "?0");
  for (const [k, v] of Object.entries(more)) res.headers.set(k, v);
  return res;
}

/** The session's refusals, as the draft says them. */
async function refused(env: Env, o: Opened, row: UploadRow, code: string, status: number, message: string, details: Record<string, unknown>, provided: number): Promise<Response> {
  if (code === "upload_offset_mismatch") return problem(offsetProblem(Number(details.receivedBytes), provided));
  if (code === "upload_too_long") return inconsistent(env, o, row);
  return saying(errorResponse(code, message, status, o.requestId, details), false);
}

/** Lengths that contradict each other end the upload: which of them is right cannot be known. */
async function inconsistent(env: Env, o: Opened, row: UploadRow | null): Promise<Response> {
  if (row) await cancelUpload(env, o, row);
  return problem(lengthProblem());
}

/** A last request that ended early was most likely cut off, so what came stays, and the client can go on. */
const cutShort = (requestId: string): Response => saying(errorResponse("upload_incomplete", "The request ended before the file did; go on from the offset", 400, requestId), false);

/** The photo at the end, or why there is none. */
async function finish(env: Env, o: Opened, row: UploadRow): Promise<Response> {
  const { requestId } = o;
  let now: Now | Response = await complete(env, o, row);
  const until = Date.now() + PATIENCE_MS;
  while (!(now instanceof Response) && now.row.state === "checking" && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    now = await bring(env, o, now.row);
  }
  if (now instanceof Response) return saying(now, false);
  if (now.row.state === "done") return photo(o, now.row);
  // Every byte is there and counted; the client asks again with an empty request.
  if (now.row.state === "checking" || now.row.state === "open") return saying(errorResponse("not_ready", "The file is still being checked; ask again", 503, requestId), false, { "retry-after": "10" });
  const { code, message } = JSON.parse(now.row.error ?? '{"code":"upload_cancelled","message":"This upload was cancelled"}') as { code: string; message: string };
  return saying(errorResponse(code, message, code === "checksum_mismatch" ? 400 : 422, requestId), false);
}

async function photo(o: Opened, row: UploadRow): Promise<Response> {
  const asset = await o.s.first<AssetRow>("photos_asset", { id: row.result_id! });
  if (!asset) return saying(errorResponse("asset_not_found", "The photo was deleted since", 404, o.requestId), false);
  return saying(successResponse({ asset: (await assetViews(o.s, [asset], o.viewer))[0]!, duplicate: row.result_id !== row.asset_id } satisfies UploadedAsset, o.requestId), true, { "upload-offset": String(row.size_bytes) });
}

async function create(request: Request, env: Env, org: string, lib: string, actorId: string, requestId: string): Promise<Response> {
  const h = request.headers;
  const last = readBoolean(h.get("upload-complete"))!;
  const fail = (code: string, message: string, status: number) => saying(errorResponse(code, message, status, requestId), false, { "upload-limit": uploadLimit() });
  const o = await openLibrary(env, org, lib, actorId, requestId, "write");
  if (o instanceof Response) return saying(o, false);
  const content = readInteger(h.get("content-length"));
  const said = readInteger(h.get("upload-length"));
  if (content !== null && content > MAX_APPEND_BYTES) return fail("payload_too_large", `Send at most ${MAX_APPEND_BYTES} bytes at a time`, 413);
  if (last && said !== null && content !== null && said !== content) return problem(lengthProblem());
  if (said !== null && content !== null && content > said) return problem(lengthProblem());
  // The space is reserved before anything is taken, so the length has to be known.
  const sizeBytes = said ?? (last ? content : null);
  if (!sizeBytes) return fail("validation_failed", "Upload-Length: how many bytes the whole file has", 400);
  const about = aboutOf(h, requestId);
  if (about instanceof Response) return saying(about, false);

  const checksum = readSha1Digest(h.get("repr-digest"));
  const known = checksum && (await sameFile(o.s, lib, checksum, o.ctx.actorId));
  if (known) {
    await request.body?.cancel();
    if (known === "hidden") return saying(hiddenFile(requestId), false);
    return saying(successResponse(known, requestId), true);
  }
  const started = await startUpload(env, o, lib, { about: { ...about, liveVideoId: h.get("x-pixelroll-live-video") }, sizeBytes, checksum }, null);
  if (started instanceof Response) return saying(started, false, { "upload-limit": uploadLimit() });
  if (started.answer.duplicate) return saying(successResponse(started.answer, requestId), true);
  const { id } = started.answer.upload;
  const opened = await openUpload(env, org, id, actorId, requestId);
  if (opened instanceof Response) return saying(opened, false);
  const { row } = opened;
  const where = { location: `/v1/organizations/${org}/photos/uploads/${id}`, "upload-limit": limits(row) };

  let at: SessionStatus | null = null;
  if (content !== 0 && request.body) {
    // An upload that was there already goes on: what it has is skipped.
    const got = await uploadContent(env.STORAGE_HUB_WORKER!, o.ctx.tenantId, id, 0, "keep", request.body, requestId);
    if (!got.ok && got.code !== "upload_complete") {
      const res = await refused(env, o, row, got.code, got.status, got.message, got.details, 0);
      return got.code === "upload_too_long" ? res : saying(res, false, where);
    }
    at = got.ok ? got.data : null;
  }
  if (last && at && at.receivedBytes < sizeBytes) return saying(cutShort(requestId), null, where);
  if (!last) return saying(new Response(null, { status: 201 }), false, { ...where, "upload-offset": String(at?.receivedBytes ?? started.answer.upload.receivedBytes) });
  return saying(await finish(env, o, row), null, where);
}

async function look(env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const u = await openUpload(env, org, id, actorId, requestId);
  if (u instanceof Response) return new Response(null, { status: u.status });
  // A request that is still sending would make this answer untrue: it is stopped first.
  const { row, at } = await bring(env, u.o, u.row, undefined, true);
  if (row.state === "failed" || row.state === "cancelled") return new Response(null, { status: 404 });
  if (row.state !== "done" && !at) return new Response(null, { status: 503, headers: { "retry-after": "10" } });
  const isDone = row.state === "done";
  return new Response(null, {
    status: 204,
    headers: { "upload-complete": isDone ? "?1" : "?0", "upload-offset": String(isDone ? row.size_bytes : at!.receivedBytes), "upload-length": String(row.size_bytes), "upload-limit": limits(row), "cache-control": "no-store" },
  });
}

async function append(request: Request, env: Env, org: string, id: string, actorId: string, requestId: string): Promise<Response> {
  const h = request.headers;
  const fail = (code: string, message: string, status: number) => saying(errorResponse(code, message, status, requestId), false);
  if (!/^application\/partial-upload\s*(;|$)/i.test(h.get("content-type") ?? "")) return fail("unsupported_media_type", "Send application/partial-upload", 415);
  if (h.has("content-encoding")) return fail("unsupported_media_type", "A part of a file is not encoded by itself", 415);
  const offset = readInteger(h.get("upload-offset"));
  const last = readBoolean(h.get("upload-complete"));
  if (offset === null || last === null) return fail("validation_failed", "Upload-Offset and Upload-Complete are needed", 400);
  const content = readInteger(h.get("content-length"));
  if (content !== null && content > MAX_APPEND_BYTES) return fail("payload_too_large", `Send at most ${MAX_APPEND_BYTES} bytes at a time`, 413);

  const u = await openUpload(env, org, id, actorId, requestId);
  if (u instanceof Response) return saying(u, false);
  const { o, row } = u;
  // A client that never heard the end of it.
  if (row.state === "done") return saying(successResponse({ ...((await (await photo(o, row)).json()) as { data: UploadedAsset }).data, duplicate: true }, requestId), true);
  if (row.state === "failed" || row.state === "cancelled") return saying(errorResponse("upload_not_found", "No such upload", 404, requestId), false);
  const said = readInteger(h.get("upload-length"));
  if ((said !== null && said !== row.size_bytes) || (content !== null && (offset + content > row.size_bytes || (last && offset + content !== row.size_bytes)))) {
    // An offset that is wrong explains a length that does not fit.
    const { at } = await bring(env, o, row, undefined, true);
    if (at && at.phase === "open" && at.receivedBytes !== offset) return problem(offsetProblem(at.receivedBytes, offset));
    return inconsistent(env, o, row);
  }
  if (row.state === "open" || content) {
    const got = await uploadContent(env.STORAGE_HUB_WORKER!, o.ctx.tenantId, id, offset, "exact", request.body, requestId);
    if (!got.ok && !(got.code === "upload_complete" && offset === row.size_bytes)) return refused(env, o, row, got.code, got.status, got.message, got.details, offset);
    if (got.ok && !last) return saying(new Response(null, { status: 204 }), false, { "upload-offset": String(got.data.receivedBytes), "upload-limit": limits(row) });
    if (got.ok && got.data.receivedBytes < row.size_bytes) return cutShort(requestId);
  }
  return finish(env, o, row);
}
