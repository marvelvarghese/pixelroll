import { AdapterError, type StorageAdapter, type StoredObject } from "./types.js";
import { amzDateOf, sha256Hex, signV4, uriEncode } from "./sigv4.js";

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

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** S3-compatible adapter (R2, S3, B2, MinIO), path-style addressing. */
export class S3Adapter implements StorageAdapter {
  readonly provider = "s3-compatible";
  readonly label: string;

  constructor(
    private readonly cfg: S3Config,
    private readonly fetchFn: FetchFn = (i, init) => fetch(i, init),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.label = cfg.label ?? `${new URL(cfg.endpoint).host}/${cfg.bucket}`;
  }

  private objectUrl(path: string): URL {
    const base = this.cfg.endpoint.replace(/\/+$/, "");
    return new URL(`${base}/${uriEncode(this.cfg.bucket, false)}/${uriEncode(path, true)}`);
  }

  private keyFor(key: string): string {
    const root = (this.cfg.rootPath ?? "").replace(/^\/+|\/+$/g, "");
    return root ? `${root}/${key}` : key;
  }

  private async send(method: string, path: string, body?: Uint8Array, extra: Record<string, string> = {}): Promise<Response> {
    const url = this.objectUrl(path);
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

  async put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    const path = this.keyFor(key);
    const sha = await sha256Hex(body);
    const res = await this.send("PUT", path, body, { "content-type": contentType, "x-amz-meta-sha256": sha });
    if (!res.ok) throw new AdapterError(this.provider, res.status, `put failed (${res.status})`);
    const etag = res.headers.get("etag")?.replace(/"/g, "") ?? null;
    return { path, providerChecksum: etag, checksumKind: "etag", sizeBytes: body.byteLength };
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    const sha = await sha256Hex(body);
    const res = await this.send("PUT", path, body, { "content-type": contentType, "x-amz-meta-sha256": sha });
    if (!res.ok) throw new AdapterError(this.provider, res.status, `overwrite failed (${res.status})`);
    const etag = res.headers.get("etag")?.replace(/"/g, "") ?? null;
    return { path, providerChecksum: etag, checksumKind: "etag", sizeBytes: body.byteLength };
  }

  async get(path: string): Promise<Response | null> {
    const res = await this.send("GET", path);
    if (res.status === 404) return null;
    if (!res.ok) throw new AdapterError(this.provider, res.status, `get failed (${res.status})`);
    return res;
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.send("HEAD", path);
    if (res.status === 404) return null;
    if (!res.ok) throw new AdapterError(this.provider, res.status, `head failed (${res.status})`);
    return {
      path,
      providerChecksum: res.headers.get("etag")?.replace(/"/g, "") ?? null,
      checksumKind: "etag",
      sizeBytes: Number(res.headers.get("content-length") ?? 0),
    };
  }

  async delete(path: string): Promise<void> {
    const res = await this.send("DELETE", path);
    if (!res.ok && res.status !== 404) throw new AdapterError(this.provider, res.status, `delete failed (${res.status})`);
  }
}
