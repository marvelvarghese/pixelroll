import { AdapterError, type AdapterErrorCode, type ByteRange } from "./types.js";

// What every HTTP adapter shares: ranges, Retry-After, error bodies, keys.

export function rangeHeader(r: ByteRange): string {
  if (!Number.isInteger(r.offset) || r.offset < 0 || (r.length !== undefined && (!Number.isInteger(r.length) || r.length < 1))) {
    throw new RangeError("range needs an offset >= 0 and a length >= 1");
  }
  return r.length === undefined ? `bytes=${r.offset}-` : `bytes=${r.offset}-${r.offset + r.length - 1}`;
}

/** Retry-After (seconds or an HTTP date) in milliseconds. */
export function retryAfterMs(res: Response, now = Date.now()): number | null {
  const v = res.headers.get("retry-after");
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** The error for a failed response; its body is drained so the connection frees. */
export async function failure(provider: string, what: string, res: Response, classify?: (status: number, body: string) => AdapterErrorCode | undefined, reason?: (body: string) => string | null): Promise<AdapterError> {
  const body = await res.text().catch(() => "");
  const code = classify?.(res.status, body);
  // The provider's own word for it (S3's AuthorizationHeaderMalformed, say), never its message, which can quote the request.
  const why = reason?.(body);
  return new AdapterError(provider, res.status, `${what} failed (${res.status}${why && /^[\w.]{1,60}$/.test(why) ? ` ${why}` : ""})`, { ...(code ? { code } : {}), retryAfterMs: retryAfterMs(res) });
}

/**
 * The response for a ranged read. A server may ignore Range and answer 200
 * with everything (some WebDAV servers do); the asked-for bytes are cut out.
 */
export function rangedResponse(res: Response, range: ByteRange | undefined): Response {
  if (!range || res.status === 206 || !res.body) return res;
  let skip = range.offset;
  let left = range.length ?? Number.POSITIVE_INFINITY;
  const cut = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      const from = Math.min(skip, chunk.byteLength);
      skip -= from;
      const part = chunk.subarray(from, from + Math.min(left, chunk.byteLength - from));
      left -= part.byteLength;
      if (part.byteLength) ctl.enqueue(part);
      if (left <= 0) ctl.terminate();
    },
  });
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(res.body.pipeThrough(cut), { status: 206, headers });
}

/** Refuses keys that a URL or a file system would resolve to somewhere else. */
export function checkKey(provider: string, key: string): string {
  const bad = !key || key.length > 1024 || key.startsWith("/") || key.split("/").some((s) => s === "" || s === "." || s === "..") || [...key].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  if (bad) throw new AdapterError(provider, 400, "invalid key", { code: "invalid" });
  return key;
}

export function trimSlashes(s: string): string {
  return s.replace(/^\/+|\/+$/g, "");
}

/** `name` under `root`, or null when it is not under it. */
export function underRoot(root: string, path: string): string | null {
  if (!root) return path;
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
}

export interface StreamedRequest {
  write(part: Uint8Array): Promise<void>;
  /** Ends the body; the response once the server has taken it all. */
  finish(): Promise<Response>;
  /** Breaks it off, and waits until the server's side of it is over. */
  abort(): Promise<void>;
}

/**
 * One request whose body is written piece by piece, for a server that takes a
 * large file only whole. `send` starts it; `refuse` turns a response that is
 * not a success into an error.
 */
export function streamedRequest(bytes: number, send: (body: ReadableStream<Uint8Array>) => Promise<Response>, refuse: (res: Response) => Promise<Error | null>): StreamedRequest {
  // Workers send a Content-Length only for a stream of known length.
  const Fixed = (globalThis as { FixedLengthStream?: new (n: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
  const pipe = Fixed ? new Fixed(bytes) : new TransformStream<Uint8Array, Uint8Array>();
  const writer = pipe.writable.getWriter();
  // An early refusal must stop the writes, which would otherwise wait for a reader that left.
  const accepted = send(pipe.readable).then(async (res) => {
    const err = await refuse(res);
    if (err) throw err;
    return res;
  });
  accepted.catch(() => undefined);
  writer.closed.catch(() => undefined);
  return {
    async write(part) {
      const wrote = writer.write(new Uint8Array(part));
      wrote.catch(() => undefined);
      // `accepted` only settles before the end when the server gave up on the upload.
      await Promise.race([wrote, accepted.then(() => wrote)]);
    },
    async finish() {
      const closed = writer.close();
      closed.catch(() => undefined);
      const res = await accepted;
      await closed;
      return res;
    },
    async abort() {
      // Not awaited: it waits for a write that nobody may be reading any more.
      writer.abort(new Error("aborted")).catch(() => undefined);
      await accepted.then((r) => r.body?.cancel()).catch(() => undefined);
    },
  };
}
