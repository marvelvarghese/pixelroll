import { createHash } from "node:crypto";
import { presignV4, type FetchFn } from "@saas/storage-adapters";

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
  /** Multipart uploads neither completed nor aborted. */
  uploads: Map<string, { key: string; meta: Record<string, string>; parts: Map<number, Uint8Array> }>;
  /** With `lock`: every version of each file, newest first. */
  versions: Map<string, Version[]>;
  fetchFn: FetchFn;
}
export interface Version {
  id: string;
  object: { body: Uint8Array; etag: string; meta: Record<string, string>; at: number } | null;
  lock?: { until: number; mode: string };
}

export function fakeS3(opts: { bucket: string; accessKeyId: string; secretAccessKey?: string; now?: () => number; partsPerPage?: number; lock?: boolean; /** Takes no notice of If-None-Match, as some services do. */ deaf?: boolean }): FakeS3 {
  const versions: FakeS3["versions"] = new Map();
  let nextVersion = 1;
  /** A bucket with Object Lock keeps every version. What a test puts in by hand is a write like any other. */
  class Versioned extends Map<string, NonNullable<Version["object"]>> {
    override set(key: string, object: NonNullable<Version["object"]>): this {
      versions.set(key, [{ id: `v${nextVersion++}`, object }, ...(versions.get(key) ?? [])]);
      return super.set(key, object);
    }
    override delete(key: string): boolean {
      versions.set(key, [{ id: `v${nextVersion++}`, object: null }, ...(versions.get(key) ?? [])]);
      return super.delete(key);
    }
    /** What is on top now. */
    settle(key: string): void {
      const top = versions.get(key)?.[0]?.object;
      if (top) super.set(key, top);
      else super.delete(key);
    }
  }
  const objects: FakeS3["objects"] = opts.lock ? new Versioned() : new Map();
  const requests: FakeS3["requests"] = [];
  const uploads: FakeS3["uploads"] = new Map();
  let nextUpload = 1;

  /** A presigned URL is good when signing the same request again gives the same signature. */
  const presigned = async (method: string, url: URL, size: number): Promise<boolean> => {
    const q = url.searchParams;
    const [accessKeyId, , region] = (q.get("X-Amz-Credential") ?? "").split("/");
    const bare = new URL(url);
    for (const k of [...q.keys()]) if (k.startsWith("X-Amz-")) bare.searchParams.delete(k);
    const signed = (q.get("X-Amz-SignedHeaders") ?? "").split(";");
    const again = await presignV4({ ...(signed.includes("content-length") ? { contentLength: size } : {}), method, url: bare, expiresIn: Number(q.get("X-Amz-Expires")), accessKeyId: accessKeyId!, secretAccessKey: opts.secretAccessKey ?? "secret", region: region!, amzDate: q.get("X-Amz-Date")! });
    return accessKeyId === opts.accessKeyId && new URL(again).searchParams.get("X-Amz-Signature") === q.get("X-Amz-Signature");
  };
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
    if (url.searchParams.has("X-Amz-Signature")) {
      const at = Date.parse((url.searchParams.get("X-Amz-Date") ?? "").replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
      if (Date.now() > at + Number(url.searchParams.get("X-Amz-Expires")) * 1000) return xmlError(403, "ExpiredRequest");
      if (!(await presigned(method, url, (init?.body as Uint8Array | undefined)?.byteLength ?? 0))) return xmlError(403, "SignatureDoesNotMatch");
    } else if (!h.get("authorization")?.startsWith(`AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/`)) return xmlError(403, "InvalidAccessKeyId");
    const [, bucket, ...rest] = url.pathname.split("/");
    if (decodeURIComponent(bucket!) !== opts.bucket) return xmlError(404, "NoSuchBucket");
    const key = decodeURIComponent(rest.join("/"));
    const q = url.searchParams;
    if (!key && q.has("object-lock")) return opts.lock ? new Response("<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled></ObjectLockConfiguration>") : xmlError(404, "ObjectLockConfigurationNotFoundError");
    if (!key && q.has("versions")) {
      const all = [...versions].filter(([k]) => k.startsWith(q.get("prefix") ?? ""));
      return new Response(`<ListVersionsResult>${all.map(([k, vs]) => vs.map((v, i) => `<${v.object ? "Version" : "DeleteMarker"}><Key>${esc(k)}</Key><VersionId>${v.id}</VersionId><IsLatest>${i === 0}</IsLatest>${v.object ? `<ETag>&quot;${v.object.etag}&quot;</ETag>` : ""}</${v.object ? "Version" : "DeleteMarker"}>`).join("")).join("")}</ListVersionsResult>`);
    }
    if (!key) return method === "GET" ? list(url) : xmlError(405, "MethodNotAllowed");
    const top = versions.get(key)?.[0];
    if (q.has("retention")) {
      if (!top?.object) return xmlError(404, "NoSuchKey");
      if (method === "GET") return top.lock ? new Response(`<Retention><Mode>${top.lock.mode}</Mode><RetainUntilDate>${new Date(top.lock.until).toISOString()}</RetainUntilDate></Retention>`) : xmlError(404, "NoSuchObjectLockConfiguration");
      const xml = new TextDecoder().decode(init!.body as Uint8Array);
      if (h.get("content-md5") !== createHash("md5").update(init!.body as Uint8Array).digest("base64")) return xmlError(400, "InvalidRequest");
      const lock = { mode: /<Mode>(\w+)</.exec(xml)![1]!, until: Date.parse(/<RetainUntilDate>([^<]+)</.exec(xml)![1]!) };
      if (top.lock && lock.until < top.lock.until) return xmlError(403, "AccessDenied");
      top.lock = lock;
      return new Response(null);
    }
    if (method === "DELETE" && q.has("versionId")) {
      const v = versions.get(key)?.find((x) => x.id === q.get("versionId"));
      if (v?.lock && v.lock.until > Date.now()) return xmlError(403, "AccessDenied");
      versions.set(key, (versions.get(key) ?? []).filter((x) => x !== v));
      (objects as Versioned).settle(key);
      return new Response(null, { status: 204 });
    }
    const o = objects.get(key);
    const taken = () => !opts.deaf && Boolean(o) && new Headers(init?.headers).get("if-none-match") === "*";
    const meta: Record<string, string> = {};
    h.forEach((v, k) => void (k.startsWith("x-amz-meta-") && (meta[k] = v)));

    if (method === "POST" && url.searchParams.has("uploads")) {
      const id = `upload-${nextUpload++}`;
      uploads.set(id, { key, meta, parts: new Map() });
      return new Response(`<InitiateMultipartUploadResult><Bucket>${opts.bucket}</Bucket><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    const uploadId = url.searchParams.get("uploadId");
    if (uploadId) {
      const u = uploads.get(uploadId);
      if (!u || u.key !== key) return xmlError(404, "NoSuchUpload");
      if (method === "DELETE") return uploads.delete(uploadId), new Response(null, { status: 204 });
      if (method === "GET") {
        const from = Number(url.searchParams.get("part-number-marker") ?? 0);
        const all = [...u.parts].filter(([n]) => n > from).sort((a, b) => a[0] - b[0]);
        const page = all.slice(0, opts.partsPerPage ?? 1000);
        const more = all.length > page.length;
        return new Response(
          `<?xml version="1.0"?><ListPartsResult><IsTruncated>${more}</IsTruncated>${more ? `<NextPartNumberMarker>${page.at(-1)![0]}</NextPartNumberMarker>` : ""}` +
            page.map(([n, b]) => `<Part><PartNumber>${n}</PartNumber><ETag>&quot;${md5(b)}&quot;</ETag><Size>${b.byteLength}</Size></Part>`).join("") +
            "</ListPartsResult>",
        );
      }
      if (method === "PUT") {
        const part = new Uint8Array(init!.body as Uint8Array);
        u.parts.set(Number(url.searchParams.get("partNumber")), part);
        return new Response(null, { headers: { etag: `"${md5(part)}"` } });
      }
      const listed = [...new TextDecoder().decode(init!.body as Uint8Array).matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>&quot;(\w+)&quot;<\/ETag>/g)];
      const parts = listed.map((m) => ({ part: u.parts.get(Number(m[1])), etag: m[2] }));
      if (!parts.length || parts.some((p) => !p.part || md5(p.part) !== p.etag)) return xmlError(400, "InvalidPart");
      if (parts.slice(0, -1).some((p) => p.part!.byteLength < 5 * 1024 * 1024)) return xmlError(400, "EntityTooSmall");
      // As R2 does: the upload goes with it.
      if (taken()) return uploads.delete(uploadId), xmlError(412, "PreconditionFailed");
      const body = new Uint8Array(Buffer.concat(parts.map((p) => p.part!)));
      const etag = `${createHash("md5").update(Buffer.concat(parts.map((p) => Buffer.from(p.etag!, "hex")))).digest("hex")}-${parts.length}`;
      objects.set(key, { body, etag, meta: u.meta, at: now() });
      uploads.delete(uploadId);
      return new Response(`<?xml version="1.0"?><CompleteMultipartUploadResult><Key>${esc(key)}</Key><ETag>&quot;${etag}&quot;</ETag></CompleteMultipartUploadResult>`);
    }
    const source = h.get("x-amz-copy-source");
    if (method === "PUT" && source) {
      const [name, version] = source.split("?versionId=");
      const path = decodeURIComponent(name!).replace(`/${opts.bucket}/`, "");
      const from = version ? versions.get(path)?.find((v) => v.id === version)?.object : objects.get(path);
      if (!from) return xmlError(404, "NoSuchKey");
      // A copy is one object however its source was sent, so its ETag can be another.
      objects.set(key, { ...from, etag: md5(from.body), at: now() });
      return new Response(`<?xml version="1.0"?><CopyObjectResult><ETag>&quot;${md5(from.body)}&quot;</ETag></CopyObjectResult>`);
    }
    if (method === "PUT") {
      if (taken()) return xmlError(412, "PreconditionFailed");
      const body = new Uint8Array(init!.body as Uint8Array);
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
  return { objects, requests, uploads, versions, fetchFn };
}
