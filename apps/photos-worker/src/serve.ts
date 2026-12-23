import type { Env } from "./env.js";
import { errorResponse } from "./http.js";
import { readFirst, StorageCallError } from "./storage-client.js";

// Files to a browser or an app, from the user's storage, whole or in part. A
// player asks for ranges, so seeking in a video reads only what it needs.

export interface Served {
  replicas: { connectionId: string; path: string }[];
  type: string;
  /** Of what is served: the file, or the part of it from `offset`. */
  size: number;
  /** Where it starts, for a video inside a photo's file. */
  offset?: number;
  filename?: string | null;
}

const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

/** `bytes=…` against a size: a range, "bad" for one that cannot be met, null for none (or one we do not do, which HTTP lets us ignore). */
export function parseRange(header: string | null, size: number): { from: number; to: number } | "bad" | null {
  const m = header ? RANGE_RE.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < Number(m[1])) return null;
  return from >= size || (!m[1] && Number(m[2]) === 0) ? "bad" : { from, to };
}

/** A name in a header: what a browser saves the file as, in any language. */
export function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const full = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${plain}"${plain === name ? "" : `; filename*=UTF-8''${full}`}`;
}

export async function serve(request: Request, env: Env, tenantId: string, file: Served, requestId: string): Promise<Response> {
  if (file.replicas.length === 0) return errorResponse("lost", "No copy is reachable", 404, requestId);
  const range = parseRange(request.headers.get("range"), file.size);
  if (range === "bad") {
    const res = errorResponse("range_not_satisfiable", "The file ends before that range", 416, requestId);
    res.headers.set("content-range", `bytes */${file.size}`);
    return res;
  }
  const at = file.offset ?? 0;
  const part = range ? { offset: at + range.from, length: range.to - range.from + 1 } : file.offset === undefined ? undefined : { offset: at, length: file.size };
  try {
    const res = await readFirst(env.STORAGE_HUB_WORKER!, tenantId, file.replicas, requestId, "interactive", part);
    const headers = new Headers({
      "content-type": file.type,
      "content-length": String(part?.length ?? file.size),
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=86400, immutable",
      // A user's file is shown, never run as a page of ours.
      "x-content-type-options": "nosniff",
      "x-pixelroll-replica": res.headers.get("x-pixelroll-replica") ?? "",
    });
    if (range) headers.set("content-range", `bytes ${range.from}-${range.to}/${file.size}`);
    if (file.filename) headers.set("content-disposition", contentDisposition("inline", file.filename));
    return new Response(res.body, { status: range ? 206 : 200, headers });
  } catch (err) {
    if (err instanceof StorageCallError) return errorResponse(err.code, "No copy answered", err.status, requestId);
    throw err;
  }
}
