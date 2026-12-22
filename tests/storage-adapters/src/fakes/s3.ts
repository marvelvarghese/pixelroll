import { createHash } from "node:crypto";
import type { FetchFn } from "@saas/storage-adapters";

// An in-memory S3 that behaves like the real one where the adapter depends on
// it: quoted MD5 ETags, x-amz-meta-*, ranges, ListObjectsV2 pages with URL
// encoding, XML errors. It checks that a request is signed and by whom, not
// the signature itself; MinIO does that in the storage conformance workflow.

const md5 = (b: Uint8Array) => createHash("md5").update(b).digest("hex");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function xmlError(status: number, code: string, headers: Record<string, string> = {}): Response {
  return new Response(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`, { status, headers: { "content-type": "application/xml", ...headers } });
}

export interface FakeS3 {
  objects: Map<string, { body: Uint8Array; etag: string; meta: Record<string, string>; at: number }>;
  requests: { method: string; url: URL }[];
  fetchFn: FetchFn;
}

export function fakeS3(opts: { bucket: string; accessKeyId: string; now?: () => number }): FakeS3 {
  const objects: FakeS3["objects"] = new Map();
  const requests: FakeS3["requests"] = [];
  const now = opts.now ?? (() => Date.UTC(2026, 11, 22));

  const list = (url: URL): Response => {
    const q = url.searchParams;
    const prefix = q.get("prefix") ?? "";
    const max = Number(q.get("max-keys") ?? 1000);
    const after = q.get("continuation-token") ? atob(q.get("continuation-token")!) : "";
    const keys = [...objects.keys()].filter((k) => k.startsWith(prefix) && Buffer.compare(Buffer.from(k), Buffer.from(after, "latin1")) > 0).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const page = keys.slice(0, max);
    const more = keys.length > page.length;
    const key = (k: string) => (q.get("encoding-type") === "url" ? encodeURIComponent(k).replace(/%2F/g, "/").replace(/%20/g, "+") : esc(k));
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${opts.bucket}</Name><IsTruncated>${more}</IsTruncated>` +
        page.map((k) => `<Contents><Key>${key(k)}</Key><LastModified>${new Date(objects.get(k)!.at).toISOString()}</LastModified><ETag>&quot;${objects.get(k)!.etag}&quot;</ETag><Size>${objects.get(k)!.body.byteLength}</Size></Contents>`).join("") +
        (more ? `<NextContinuationToken>${btoa(Buffer.from(page[page.length - 1]!).toString("latin1"))}</NextContinuationToken>` : "") +
        (q.get("encoding-type") === "url" ? "<EncodingType>url</EncodingType>" : "") +
        "</ListBucketResult>",
      { headers: { "content-type": "application/xml" } },
    );
  };

  const fetchFn: FetchFn = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    requests.push({ method, url });
    const h = new Headers(init?.headers);
    if (!h.get("authorization")?.startsWith(`AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/`)) return xmlError(403, "InvalidAccessKeyId");
    const [, bucket, ...rest] = url.pathname.split("/");
    if (decodeURIComponent(bucket!) !== opts.bucket) return xmlError(404, "NoSuchBucket");
    const key = decodeURIComponent(rest.join("/"));
    if (!key) return method === "GET" ? list(url) : xmlError(405, "MethodNotAllowed");
    const o = objects.get(key);
    if (method === "PUT") {
      const body = new Uint8Array(init!.body as Uint8Array);
      const meta: Record<string, string> = {};
      h.forEach((v, k) => void (k.startsWith("x-amz-meta-") && (meta[k] = v)));
      objects.set(key, { body, etag: md5(body), meta, at: now() });
      return new Response(null, { headers: { etag: `"${md5(body)}"` } });
    }
    if (method === "DELETE") return objects.delete(key), new Response(null, { status: 204 });
    if (!o) return method === "HEAD" ? new Response(null, { status: 404 }) : xmlError(404, "NoSuchKey");
    const headers: Record<string, string> = { etag: `"${o.etag}"`, "last-modified": new Date(o.at).toUTCString(), ...o.meta };
    if (method === "HEAD") return new Response(null, { headers: { ...headers, "content-length": String(o.body.byteLength) } });
    const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
    if (!r) return new Response(o.body, { headers });
    const from = Number(r[1]);
    if (from >= o.body.byteLength) return xmlError(416, "InvalidRange");
    return new Response(o.body.slice(from, r[2] ? Number(r[2]) + 1 : undefined), { status: 206, headers });
  };
  return { objects, requests, fetchFn };
}
