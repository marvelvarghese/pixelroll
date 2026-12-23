// The resumable-upload draft of the IETF, as both servers that speak it need it:
// the native photos API and each virtual Immich server
// (draft-ietf-httpbis-resumable-upload-16, interop version 11; large-uploads
// design §2). What is here is the wire: header fields and problem types.
//
// A Worker cannot send the interim 104 response that tells a client, while its
// first request is still under way, where to go on. The draft lets a server
// leave it out. A client that may be cut off therefore starts with an empty
// request (`Upload-Complete: ?0`), whose answer names the upload.

/** One request's most, for `max-append-size`: Cloudflare refuses a body of 100 MB before a Worker sees it. */
export const MAX_APPEND_BYTES = 95 * 1024 * 1024;

/** A structured-field boolean (`?1`, `?0`); null when it is not there or is something else, which the draft treats alike. */
export function readBoolean(v: string | null): boolean | null {
  const m = /^\s*\?([01])\s*(?:;.*)?$/.exec(v ?? "");
  return m ? m[1] === "1" : null;
}

/** A structured-field integer that is not negative. */
export function readInteger(v: string | null): number | null {
  const m = /^\s*(\d{1,15})\s*(?:;.*)?$/.exec(v ?? "");
  return m ? Number(m[1]) : null;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The SHA-1 in a `Repr-Digest` field (`sha=:<base64>:`), in hex; null when there is none. */
export function readSha1Digest(v: string | null): string | null {
  const m = /(?:^|,)\s*sha=:([A-Za-z0-9+/=]+):/.exec(v ?? "");
  // 20 bytes are 27 characters and one of padding.
  if (!m || !/^[A-Za-z0-9+/]{27}=$/.test(m[1]!)) return null;
  const bits = [...m[1]!.slice(0, 27)].map((c) => BASE64.indexOf(c).toString(2).padStart(6, "0")).join("");
  return bits.slice(0, 160).replace(/.{4}/g, (n) => parseInt(n, 2).toString(16));
}

export interface UploadLimits {
  maxSize?: number;
  /** Seconds the upload still has. */
  maxAge?: number;
}

export function uploadLimit(l: UploadLimits = {}): string {
  return [...(l.maxSize === undefined ? [] : [`max-size=${l.maxSize}`]), "min-size=1", `max-append-size=${MAX_APPEND_BYTES}`, ...(l.maxAge === undefined ? [] : [`max-age=${Math.max(0, Math.floor(l.maxAge))}`])].join(", ");
}

const PROBLEMS = "https://iana.org/assignments/http-problem-types#";

/** A problem document (RFC 9457) and how it is sent: `Response.json(p.body, p.init)`. */
export interface UploadProblem {
  body: Record<string, unknown>;
  init: { status: number; headers: Record<string, string> };
}

export function offsetProblem(expected: number, provided: number): UploadProblem {
  return {
    body: { type: `${PROBLEMS}mismatching-upload-offset`, title: "offset from request does not match offset of resource", "expected-offset": expected, "provided-offset": provided },
    init: { status: 409, headers: { "content-type": "application/problem+json", "upload-complete": "?0", "upload-offset": String(expected) } },
  };
}

export function lengthProblem(): UploadProblem {
  return { body: { type: `${PROBLEMS}inconsistent-upload-length`, title: "inconsistent length values for upload" }, init: { status: 400, headers: { "content-type": "application/problem+json", "upload-complete": "?0" } } };
}
