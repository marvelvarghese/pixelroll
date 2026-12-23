import { errorResponse } from "./http.js";

// What an upload request carries, for the routes that take a file as the body.

/** One request's limit; larger files go through the large-uploads side door. */
export const MAX_UPLOAD = 95 * 1024 * 1024;

/** `x-pixelroll-filename`, percent-encoded by our clients because a header holds only Latin-1. */
export function filenameOf(headers: Headers): string | null {
  const raw = headers.get("x-pixelroll-filename") ?? "";
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    // Sent as it is, with a % in it.
  }
  // The name only: no folders, no control characters.
  return [...(name.split(/[/\\]/).pop() ?? "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").trim()].slice(0, 200).join("") || null;
}

export async function readUpload(request: Request, requestId: string): Promise<Uint8Array | Response> {
  const tooLarge = () => errorResponse("payload_too_large", "This file is over 95 MB, which is too large to send this way. Let OneDrive, Dropbox or Nextcloud back up large videos, and set that folder as a camera folder in PixelRoll", 413, requestId);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD) return tooLarge();
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) return errorResponse("validation_failed", "Empty file", 400, requestId);
  return bytes.byteLength > MAX_UPLOAD ? tooLarge() : bytes;
}
