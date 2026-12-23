import { checkKey, failure, rangedResponse, rangeHeader, trimSlashes, underRoot } from "./http.js";
import { hashOf } from "./hash.js";
import { amzDateOf, presignV4, sha256Hex, signV4, uriEncode } from "./sigv4.js";
import {
  AdapterError,
  defaultFetch,
  type AdapterCapabilities,
  type AdapterErrorCode,
  type FetchFn,
  type FileEntry,
  type GetOptions,
  type ListOptions,
  type ListPage,
  type ObjectLock,
  type PresignOptions,
  type StorageAdapter,
  type StoredObject,
  type UploadOptions,
  type UploadSession,
  nameTaken,
  type PutOptions,
} from "./types.js";
import { heldFrom, LINK_SECONDS, partCount, partSize, type OpenUpload, type ResumableUploads } from "./resumable.js";
import { elements, text } from "./xml.js";

export interface S3Config {
  /** e.g. https://<account>.r2.cloudflarestorage.com, https://s3.us-east-1.amazonaws.com */
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Key prefix inside the bucket (the connection's root_path). */
  rootPath?: string;
  label?: string;
}

const MIB = 1024 * 1024;
/** S3's rules: 5 MiB to 5 GiB a part (the last may be smaller), 10,000 parts. */
const MIN_PART = 8 * MIB;
const MAX_PARTS = 10_000;
/** A part a browser sends by itself: fewer, larger requests. */
const DIRECT_PART = 16 * MIB;

/** 8 MiB parts, or bigger ones for a file that would need over 10,000 of them. */
export function s3PartBytes(sizeBytes: number): number {
  const need = Math.ceil(sizeBytes / MAX_PARTS / MIB) * MIB;
  const part = Math.max(MIN_PART, need);
  if (part > 64 * MIB) throw new RangeError(`a file of ${sizeBytes} bytes is over the 625 GiB this adapter can write`);
  return part;
}

export const S3_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "etag",
  quotaApi: false,
  // Where the bucket has it: `lock.enabled()` says.
  objectLock: true,
  presign: true,
  uploadSession: true,
  delta: false,
  // S3 allows 5 GiB; a part is held in a Worker's memory, so it stays small.
  maxPartBytes: 64 * MIB,
  rateLimitHint: { requestsPerSecond: 50, concurrency: 8 },
};

const unquote = (etag: string | null | undefined): string | null => etag?.replace(/^W\//, "").replace(/"/g, "") ?? null;

/** The most CopyObject takes. */
const COPY_MAX = 5 * 1024 ** 3;

/** S3's error code, where the status alone misleads. */
function classify(status: number, body: string): AdapterErrorCode | undefined {
  const code = text(body, "Code");
  if (code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch" || code === "ExpiredToken") return "auth";
  if (code === "SlowDown" || code === "TooManyRequests") return "throttled";
  if (code === "QuotaExceeded" || code === "XMinioStorageFull" || code === "XMinioAdminBucketQuotaExceeded") return "quota";
  // B2 answers 503 for "try again"; S3's 503 without a body is a slow-down too.
  return status === 503 ? "throttled" : undefined;
}

/** S3-compatible adapter (R2, S3, B2, MinIO), path-style addressing. */
export class S3Adapter implements StorageAdapter {
  readonly provider = "s3-compatible";
  readonly label: string;
  readonly capabilities = S3_CAPABILITIES;
  private readonly root: string;

  constructor(
    private readonly cfg: S3Config,
    private readonly fetchFn: FetchFn = defaultFetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.label = cfg.label ?? `${new URL(cfg.endpoint).host}/${cfg.bucket}`;
    this.root = trimSlashes(cfg.rootPath ?? "");
  }

  private bucketUrl(): string {
    return `${this.cfg.endpoint.replace(/\/+$/, "")}/${uriEncode(this.cfg.bucket, false)}`;
  }

  private objectUrl(path: string): URL {
    return new URL(`${this.bucketUrl()}/${uriEncode(checkKey(this.provider, path), true)}`);
  }

  private keyFor(key: string): string {
    checkKey(this.provider, key);
    return this.root ? `${this.root}/${key}` : key;
  }

  private async send(method: string, url: URL, body?: Uint8Array, extra: Record<string, string> = {}): Promise<Response> {
    const payloadHash = await sha256Hex(body ?? new Uint8Array());
    const headers = await signV4({
      method,
      url,
      headers: extra,
      payloadHash,
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      region: this.cfg.region,
      amzDate: amzDateOf(this.now()),
    });
    delete headers.host;
    const init: RequestInit = { method, headers };
    if (body) init.body = new Uint8Array(body);
    return this.fetchFn(url.toString(), init);
  }

  private failed(what: string, res: Response): Promise<AdapterError> {
    return failure(this.provider, what, res, classify, (body) => text(body, "Code"));
  }

  /** S3 and R2 answer 412 when the name is taken. A service without the header may say 501; one that does not know it takes no notice. */
  private async onlyNew(exclusive: boolean, send: (headers: Record<string, string>) => Promise<Response>): Promise<Response> {
    if (!exclusive) return send({});
    const res = await send({ "if-none-match": "*" });
    if (res.status !== 412 && res.status !== 501) return res;
    await res.body?.cancel();
    if (res.status === 412) throw nameTaken(this.provider);
    return send({});
  }

  private async write(path: string, body: Uint8Array, contentType: string, what: string, exclusive = false): Promise<StoredObject> {
    const sha256 = await sha256Hex(body);
    const res = await this.onlyNew(exclusive, (only) => this.send("PUT", this.objectUrl(path), body, { "content-type": contentType, "x-amz-meta-sha256": sha256, ...only }));
    if (!res.ok) throw await this.failed(what, res);
    return { path, providerChecksum: unquote(res.headers.get("etag")), checksumKind: "etag", sizeBytes: body.byteLength, sha256 };
  }

  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    return this.write(this.keyFor(key), body, contentType, "put", opts.exclusive);
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    return this.write(path, body, contentType, "overwrite");
  }

  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const res = await this.send("GET", this.objectUrl(path), undefined, opts.range ? { range: rangeHeader(opts.range) } : {});
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("get", res);
    return rangedResponse(res, opts.range);
  }

  async find(key: string): Promise<StoredObject | null> {
    return this.head(this.keyFor(key));
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.send("HEAD", this.objectUrl(path));
    if (res.status === 404) return null;
    if (!res.ok) throw await this.failed("head", res);
    const modified = Date.parse(res.headers.get("last-modified") ?? "");
    return {
      path,
      providerChecksum: unquote(res.headers.get("etag")),
      checksumKind: "etag",
      sizeBytes: Number(res.headers.get("content-length") ?? 0),
      sha256: res.headers.get("x-amz-meta-sha256"),
      modifiedAt: Number.isFinite(modified) ? modified : null,
    };
  }

  async delete(path: string): Promise<void> {
    const res = await this.send("DELETE", this.objectUrl(path));
    if (!res.ok && res.status !== 404) throw await this.failed("delete", res);
    await res.body?.cancel();
  }

  /** S3 has no move: a copy inside the bucket, looked at, and then the old one goes. */
  async move(path: string, key: string): Promise<StoredObject | null> {
    const [from, target] = [await this.head(path), this.keyFor(key)];
    if (!from) return null;
    if (target === path) return from;
    if (from.sizeBytes > COPY_MAX) throw new AdapterError(this.provider, 400, "too big to be copied in one request", { code: "invalid" });
    const res = await this.send("PUT", this.objectUrl(target), undefined, { "x-amz-copy-source": `/${uriEncode(this.cfg.bucket, false)}/${uriEncode(path, true)}` });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("copy", res);
    // As with a multipart upload, a 200 can hold an error.
    const error = text(await res.text(), "Code");
    if (error) throw new AdapterError(this.provider, 502, `copy failed (${error})`, { code: classify(200, `<Code>${error}</Code>`) ?? "unavailable" });
    const there = await this.head(target);
    if (there?.sizeBytes !== from.sizeBytes) throw new AdapterError(this.provider, 502, "the copy is not there, or is not whole", { code: "unavailable" });
    await this.delete(path);
    return there;
  }

  /** ListObjectsV2, in key order. Folder markers (zero-byte keys ending in `/`) are left out. */
  async list(opts: ListOptions = {}): Promise<ListPage> {
    const url = new URL(this.bucketUrl());
    const prefix = `${this.root ? `${this.root}/` : ""}${opts.prefix ?? ""}`;
    url.searchParams.set("list-type", "2");
    url.searchParams.set("encoding-type", "url");
    url.searchParams.set("max-keys", String(Math.min(1000, Math.max(1, opts.limit ?? 1000))));
    if (prefix) url.searchParams.set("prefix", prefix);
    if (opts.cursor) url.searchParams.set("continuation-token", opts.cursor);
    // URLSearchParams writes a space as `+`; SigV4 signs %20, so send that.
    url.search = url.search.replace(/\+/g, "%20");
    const res = await this.send("GET", url);
    if (!res.ok) throw await this.failed("list", res);
    const xml = await res.text();
    const encoded = text(xml, "EncodingType") === "url";
    const entries: FileEntry[] = [];
    for (const c of elements(xml, "Contents")) {
      const raw = text(c, "Key") ?? "";
      const path = encoded ? decodeURIComponent(raw.replace(/\+/g, "%20")) : raw;
      const name = underRoot(this.root, path);
      if (!name || path.endsWith("/")) continue;
      const modified = Date.parse(text(c, "LastModified") ?? "");
      entries.push({
        path,
        name,
        providerChecksum: unquote(text(c, "ETag")),
        checksumKind: "etag",
        sizeBytes: Number(text(c, "Size") ?? 0),
        modifiedAt: Number.isFinite(modified) ? modified : null,
      });
    }
    const next = text(xml, "IsTruncated") === "true" ? text(xml, "NextContinuationToken") : null;
    if (text(xml, "IsTruncated") === "true" && !next) throw new AdapterError(this.provider, 502, "list was cut short without a continuation token");
    return { entries, cursor: next };
  }

  private partUrl(path: string, params: Record<string, string>): URL {
    const url = this.objectUrl(path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url;
  }

  /** Publishes a multipart upload; S3 can answer 200 and then report an error in the body. */
  private async completeParts(path: string, uploadId: string, etags: string[], exclusive = false): Promise<string> {
    const xml = `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>&quot;${e}&quot;</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
    const res = await this.onlyNew(exclusive, (only) => this.send("POST", this.partUrl(path, { uploadId }), new TextEncoder().encode(xml), { "content-type": "application/xml", ...only }));
    if (!res.ok) throw await this.failed("complete upload", res);
    const body = await res.text();
    const error = text(body, "Code");
    const etag = unquote(text(body, "ETag"));
    if (error || !etag) throw new AdapterError(this.provider, 502, `complete upload failed (${error ?? "no ETag"})`, { code: classify(200, body) ?? "unavailable" });
    return etag;
  }

  /** The whole parts of an upload, by number; null when S3 no longer knows it. */
  private async listParts(path: string, u: OpenUpload): Promise<Map<number, string> | null> {
    const parts = new Map<number, string>();
    for (let marker = ""; ; ) {
      const res = await this.send("GET", this.partUrl(path, { uploadId: u.ref.uploadId!, ...(marker ? { "part-number-marker": marker } : {}) }));
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) throw await this.failed("list parts", res);
      const xml = await res.text();
      for (const p of elements(xml, "Part")) {
        const n = Number(text(p, "PartNumber"));
        const etag = unquote(text(p, "ETag"));
        // One of the wrong size is as good as missing: it is asked for again.
        if (etag && n >= 1 && n <= partCount(u) && Number(text(p, "Size")) === partSize(u, n)) parts.set(n, etag);
      }
      const next = text(xml, "IsTruncated") === "true" ? text(xml, "NextPartNumberMarker") : null;
      if (!next || next === marker) return parts;
      marker = next;
    }
  }

  /**
   * Multipart uploads that go on over many calls. A browser sends parts to
   * presigned addresses, each for one part of one upload: once the upload is
   * finished or dropped, the address writes nothing.
   *
   * `ref.md5` keeps the MD5 of each part that went through us. When every part
   * did, the final ETag proves the object; a part from a browser leaves a gap.
   */
  readonly resumable: ResumableUploads = {
    // The largest object R2 and older S3 services take, and well within 10,000 parts of 64 MiB.
    // Parts of 32 MiB: one and its copy have to fit in a Worker's 128 MB.
    maxBytes: 32 * MIB * MAX_PARTS,
    open: async (key, opts) => {
      const path = this.keyFor(key);
      const created = await this.send("POST", this.partUrl(path, { uploads: "" }), undefined, { "content-type": opts.contentType });
      if (!created.ok) throw await this.failed("start upload", created);
      const uploadId = text(await created.text(), "UploadId");
      if (!uploadId) throw new AdapterError(this.provider, 502, "start upload returned no upload id");
      return { key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: Math.max(DIRECT_PART, s3PartBytes(opts.sizeBytes)), ref: { uploadId, md5: "" } };
    },
    append: async (u, offset, part) => {
      const at = offset / u.partBytes;
      const res = await this.send("PUT", this.partUrl(this.keyFor(u.key), { partNumber: String(at + 1), uploadId: u.ref.uploadId! }), part);
      if (!res.ok) throw await this.failed(`part ${at + 1}`, res);
      await res.body?.cancel();
      const before = (u.ref.md5 ?? "").slice(0, at * 32);
      const md5 = before.length === at * 32 ? before + hashOf("md5", part) : before;
      return { ...u, ref: { ...u.ref, md5 } };
    },
    held: async (u) => {
      const path = this.keyFor(u.key);
      const parts = await this.listParts(path, u);
      if (parts) return heldFrom(u, parts.keys());
      // Finished before, and the answer was lost.
      return (await this.head(path))?.sizeBytes === u.sizeBytes ? { bytes: u.sizeBytes, parts: null } : null;
    },
    finish: async (u) => {
      const path = this.keyFor(u.key);
      const parts = await this.listParts(path, u);
      let etag: string | null = null;
      if (parts) {
        const etags = Array.from({ length: partCount(u) }, (_, i) => parts.get(i + 1));
        if (etags.some((e) => e === undefined)) throw new AdapterError(this.provider, 400, `the bucket holds ${parts.size} of ${etags.length} parts`, { code: "invalid" });
        etag = await this.completeParts(path, u.ref.uploadId!, etags as string[], u.exclusive);
      }
      // Asked for, not assumed: the size is what the bucket says it is.
      const o = await this.head(path);
      if (!o) throw new AdapterError(this.provider, 404, "the file is not there after the upload");
      const md5s = (u.ref.md5 ?? "").match(/../g) ?? [];
      const ours = md5s.length === partCount(u) * 16 ? `${hashOf("md5", Uint8Array.from(md5s, (h) => parseInt(h, 16)))}-${partCount(u)}` : null;
      const providerChecksum = etag ?? o.providerChecksum;
      return { ...o, providerChecksum, ...(ours !== null && providerChecksum === ours ? { verified: true } : {}) };
    },
    cancel: async (u) => {
      const path = this.keyFor(u.key);
      const res = await this.send("DELETE", this.partUrl(path, { uploadId: u.ref.uploadId! }));
      if (!res.ok && res.status !== 404) throw await this.failed("abort upload", res);
      await res.body?.cancel();
      if (!u.exclusive) await this.delete(path);
    },
    links: async (u, parts) => {
      const now = this.now();
      const path = this.keyFor(u.key);
      const signed = parts.map(async (n) => ({
        n,
        url: await presignV4({
          method: "PUT",
          url: this.partUrl(path, { partNumber: String(n), uploadId: u.ref.uploadId! }),
          expiresIn: LINK_SECONDS,
          accessKeyId: this.cfg.accessKeyId,
          secretAccessKey: this.cfg.secretAccessKey,
          region: this.cfg.region,
          amzDate: amzDateOf(now),
          // The size is part of what is signed, so nothing larger or smaller is taken.
          contentLength: partSize(u, n),
        }),
      }));
      return { kind: "parts", parts: await Promise.all(signed), expiresAt: now.getTime() + LINK_SECONDS * 1000 };
    },
  };

  /**
   * Multipart upload. Each part is signed with its SHA-256, so the server
   * refuses a damaged one; the final ETag is the MD5 of the parts' MD5s where
   * the bucket is not encrypted with its own keys, and then proves the whole.
   */
  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    const path = this.keyFor(key);
    const partBytes = s3PartBytes(opts.sizeBytes);
    const target = (params: Record<string, string>): URL => this.partUrl(path, params);
    const created = await this.send("POST", target({ uploads: "" }), undefined, {
      "content-type": opts.contentType,
      ...(opts.sha256 ? { "x-amz-meta-sha256": opts.sha256 } : {}),
    });
    if (!created.ok) throw await this.failed("start upload", created);
    const uploadId = text(await created.text(), "UploadId");
    if (!uploadId) throw new AdapterError(this.provider, 502, "start upload returned no upload id");
    const parts: { etag: string; md5: string }[] = [];
    let sent = 0;

    return {
      partBytes,
      write: async (part) => {
        const partNumber = String(parts.length + 1);
        const res = await this.send("PUT", target({ partNumber, uploadId }), part);
        if (!res.ok) throw await this.failed(`part ${partNumber}`, res);
        const etag = res.headers.get("etag");
        if (!etag) throw new AdapterError(this.provider, 502, `part ${partNumber} returned no ETag`);
        parts.push({ etag, md5: hashOf("md5", part) });
        sent += part.byteLength;
      },
      complete: async () => {
        const etag = await this.completeParts(path, uploadId, parts.map((p) => unquote(p.etag)!), opts.exclusive);
        const md5s = new Uint8Array(parts.flatMap((p) => p.md5.match(/../g)!.map((h) => parseInt(h, 16))));
        const verified = etag === `${hashOf("md5", md5s)}-${parts.length}`;
        return { path, providerChecksum: etag, checksumKind: "etag", sizeBytes: sent, sha256: opts.sha256 ?? null, ...(verified ? { verified } : {}) };
      },
      abort: async () => {
        const res = await this.send("DELETE", target({ uploadId }));
        if (!res.ok && res.status !== 404) throw await this.failed("abort upload", res);
        await res.body?.cancel();
      },
    };
  }

  async presign(path: string, opts: PresignOptions): Promise<string> {
    return presignV4({
      method: opts.method,
      url: this.objectUrl(path),
      expiresIn: opts.expiresIn,
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      region: this.cfg.region,
      amzDate: amzDateOf(this.now()),
    });
  }

  private withQuery(url: URL, params: Record<string, string>): URL {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.search = url.search.replace(/\+/g, "%20");
    return url;
  }

  readonly lock: ObjectLock = {
    enabled: async () => {
      const res = await this.send("GET", this.withQuery(new URL(this.bucketUrl()), { "object-lock": "" }));
      if (res.ok) return text(await res.text(), "ObjectLockEnabled") === "Enabled";
      // No such setting, or a server that has never heard of it.
      if ([400, 404, 405, 501].includes(res.status)) return void (await res.body?.cancel()), false;
      throw await this.failed("read the bucket's Object Lock", res);
    },
    get: async (path) => {
      const res = await this.send("GET", this.withQuery(this.objectUrl(path), { retention: "" }));
      if ([400, 404, 501].includes(res.status)) return void (await res.body?.cancel()), null;
      if (!res.ok) throw await this.failed("read a lock", res);
      const xml = await res.text();
      const [mode, until] = [text(xml, "Mode")?.toLowerCase(), Date.parse(text(xml, "RetainUntilDate") ?? "")];
      return Number.isFinite(until) && (mode === "governance" || mode === "compliance") ? { until, mode } : null;
    },
    set: async (path, until, mode) => {
      const body = new TextEncoder().encode(`<Retention xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Mode>${mode.toUpperCase()}</Mode><RetainUntilDate>${new Date(until).toISOString()}</RetainUntilDate></Retention>`);
      const md5 = btoa(String.fromCharCode(...(hashOf("md5", body).match(/../g) ?? []).map((h) => parseInt(h, 16))));
      const res = await this.send("PUT", this.withQuery(this.objectUrl(path), { retention: "" }), body, { "content-md5": md5, "content-type": "application/xml" });
      if (!res.ok) throw await this.failed("lock", res);
      await res.body?.cancel();
      const now = await this.lock.get(path);
      if (!now || now.until < until - 1000) throw new AdapterError(this.provider, 502, "the lock is not on after it was set", { code: "unavailable" });
      return now;
    },
    recover: async (path, providerChecksum, opts = {}) => {
      const all = await this.versions(path);
      const at = all.findIndex((v) => !v.marker && v.etag === providerChecksum);
      if (at < 0) return false;
      if (all.slice(0, at).every((v) => v.marker)) {
        // Only deleted: with the marks taken away it is there again, and still locked.
        for (const v of all.slice(0, at)) {
          const res = await this.send("DELETE", this.withQuery(this.objectUrl(path), { versionId: v.id }));
          if (!res.ok && res.status !== 404) throw await this.failed("take away a delete marker", res);
          await res.body?.cancel();
        }
        return true;
      }
      if (opts.deletedOnly) return false;
      // Written over: a copy of the old version goes on top. The new one is not locked yet.
      const res = await this.send("PUT", this.objectUrl(path), undefined, { "x-amz-copy-source": `/${uriEncode(this.cfg.bucket, false)}/${uriEncode(path, true)}?versionId=${uriEncode(all[at]!.id, false)}` });
      if (!res.ok) throw await this.failed("bring back a version", res);
      const error = text(await res.text(), "Code");
      if (error) throw new AdapterError(this.provider, 502, `bringing back a version failed (${error})`, { code: classify(200, `<Code>${error}</Code>`) ?? "unavailable" });
      return true;
    },
  };

  /** Every version of one file, newest first, and the marks that say it was deleted. */
  private async versions(path: string): Promise<{ id: string; etag: string | null; marker: boolean }[]> {
    const res = await this.send("GET", this.withQuery(new URL(this.bucketUrl()), { versions: "", prefix: path, "max-keys": "1000" }));
    if (!res.ok) throw await this.failed("list versions", res);
    // Versions and markers stand in one order, newest first within a key.
    return [...(await res.text()).matchAll(/<(Version|DeleteMarker)>([\s\S]*?)<\/\1>/g)]
      .filter((m) => text(m[2]!, "Key") === path)
      .map((m) => ({ id: text(m[2]!, "VersionId") ?? "null", etag: unquote(text(m[2]!, "ETag")), marker: m[1] === "DeleteMarker", latest: text(m[2]!, "IsLatest") === "true", at: Date.parse(text(m[2]!, "LastModified") ?? "") || 0 }))
      .sort((a, b) => Number(b.latest) - Number(a.latest) || b.at - a.at);
  }

  /** S3 has no quota call: usage comes from the ledger, the limit from the cap. */
  async quota(): Promise<null> {
    return null;
  }
}
