import { bytesSource, readMetadata, typeOf } from "@saas/media";
import type { InspectedFile } from "@saas/contracts/photos";
import { makeClip, makeStills, needsClip } from "./derive.js";
import type { Env } from "./env.js";
import { errorResponse, successResponse } from "./http.js";
import { filenameOf, readUpload } from "./upload.js";
import { heldOriginal } from "./original.js";

// POST …/photos/assets:inspect, the body is the file: what PixelRoll would make
// of it, with nothing stored. It runs the pipeline's own readers and the same
// Images and Media bindings, so it needs no storage connection.

export const INSPECT_RE = /^\/v1\/organizations\/([^/]+)\/photos\/assets:inspect$/;

const base64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};

/** What a made file still says of its origin, beside its size and codec: nothing, it is hoped. */
async function said(b: Uint8Array): Promise<string[]> {
  const plain = new Set(["container", "kind", "width", "height", "durationMs", "fps", "videoCodec", "audioCodec", "orientation"]);
  const m = await readMetadata(bytesSource(b));
  return Object.entries(m ?? {}).filter(([k, v]) => v !== undefined && !plain.has(k)).map(([k, v]) => `${k}: ${JSON.stringify(v).slice(0, 100)}`);
}

export async function handleInspect(request: Request, env: Env, requestId: string): Promise<Response> {
  const type = typeOf(request.headers.get("content-type") ?? "", filenameOf(request.headers));
  if (!type) return errorResponse("unsupported_media_type", "Not a photo or video type PixelRoll takes", 415, requestId);
  const file = await readUpload(request, requestId);
  if (file instanceof Response) return file;
  const original = heldOriginal(file, type);
  const meta = await readMetadata(original.source, type);
  try {
    const stills = await makeStills(env, original, meta);
    const clip = meta && type.startsWith("video/") && needsClip(file.byteLength, meta) ? await makeClip(env, original, meta) : null;
    const thumb = stills.files.find((f) => f.kind === "thumb");
    const data: InspectedFile = {
      type,
      sizeBytes: file.byteLength,
      metadata: meta && { ...meta, previews: undefined, bitmap: undefined },
      thumbnail: stills.still,
      reason: stills.still === "icon" ? stills.reason : null,
      playback: type.startsWith("video/") ? (clip ? "preview" : "original") : null,
      made: await Promise.all([...stills.files, ...(clip ? [clip] : [])].map(async (f) => ({ kind: f.kind, mime: f.mime, width: f.width, height: f.height, sizeBytes: f.bytes.byteLength, says: await said(f.bytes) }))),
      thumbnailData: thumb ? `data:${thumb.mime};base64,${base64(thumb.bytes)}` : null,
    };
    return successResponse(data, requestId);
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    console.warn(JSON.stringify({ level: "warn", msg: "photos.inspect_failed", requestId, type, code: typeof code === "number" ? code : null, error: message }));
    return errorResponse("media_unavailable", "The media service did not answer; try again", 502, requestId, { ...(typeof code === "number" ? { serviceCode: code } : {}), serviceMessage: message });
  }
}
