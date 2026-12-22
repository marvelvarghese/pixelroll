import { checkKey, failure, rangedResponse, rangeHeader, trimSlashes, underRoot } from "./http.js";
import { amzDateOf, sha256Hex, signV4, uriEncode } from "./sigv4.js";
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
  type StorageAdapter,
  type StoredObject,
} from "./types.js";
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

export const S3_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "etag",
  quotaApi: false,
  objectLock: false,
  presign: false,
  uploadSession: false,
  delta: false,
  maxPartBytes: null,
  rateLimitHint: { requestsPerSecond: 50, concurrency: 8 },
};

const unquote = (etag: string | null | undefined): string | null => etag?.replace(/^W\//, "").replace(/"/g, "") ?? null;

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

  private async write(path: string, body: Uint8Array, contentType: string, what: string): Promise<StoredObject> {
    const sha256 = await sha256Hex(body);
    const res = await this.send("PUT", this.objectUrl(path), body, { "content-type": contentType, "x-amz-meta-sha256": sha256 });
    if (!res.ok) throw await failure(this.provider, what, res, classify);
    return { path, providerChecksum: unquote(res.headers.get("etag")), checksumKind: "etag", sizeBytes: body.byteLength, sha256 };
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    return this.write(this.keyFor(key), body, contentType, "put");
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
    if (!res.ok) throw await failure(this.provider, "get", res, classify);
    return rangedResponse(res, opts.range);
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.send("HEAD", this.objectUrl(path));
    if (res.status === 404) return null;
    if (!res.ok) throw await failure(this.provider, "head", res, classify);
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
    if (!res.ok && res.status !== 404) throw await failure(this.provider, "delete", res, classify);
    await res.body?.cancel();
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
    if (!res.ok) throw await failure(this.provider, "list", res, classify);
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

  /** S3 has no quota call: usage comes from the ledger, the limit from the cap. */
  async quota(): Promise<null> {
    return null;
  }
}
