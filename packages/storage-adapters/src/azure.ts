import { hasherFor, hashOf } from "./hash.js";
import { checkKey, failure, rangedResponse, rangeHeader, trimSlashes, underRoot } from "./http.js";
import { uriEncode } from "./sigv4.js";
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
  type UploadOptions,
  type UploadSession,
  nameTaken,
  type PutOptions,
} from "./types.js";
import { heldFrom, partCount, partSize, type OpenUpload, type ResumableUploads } from "./resumable.js";
import { decodeEntities, elements, text } from "./xml.js";

// Azure Blob Storage adapter (https://learn.microsoft.com/rest/api/storageservices).
// One container; a file's `path` is its blob name. It signs in with the
// account's key (Shared Key) or with a SAS token, which can be limited to the
// one container and to a time, and is the better choice.
//
// Azure keeps a blob's MD5. For a blob sent whole it computes it; for one sent
// in blocks it checks the MD5 of each block and keeps the whole's as it is told.

export interface AzureConfig {
  /** The blob service's address, such as https://account.blob.core.windows.net. */
  url: string;
  account: string;
  container: string;
  /** An account key, or a SAS token ("sv=…&sig=…"). */
  accountKey: string;
  rootPath?: string;
  label?: string;
}

const VERSION = "2021-12-02";
const MIB = 1024 * 1024;
const PART = 8 * MIB;
const MAX_BLOCKS = 50_000;

export const AZURE_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "md5",
  quotaApi: false,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: false,
  maxPartBytes: 64 * MIB,
  rateLimitHint: { requestsPerSecond: 50, concurrency: 8 },
};

export const isSas = (key: string): boolean => /(^|[?&])sig=/.test(key);

const bytesOf = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const base64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
const hexToBase64 = (hex: string): string => base64(new Uint8Array((hex.match(/../g) ?? []).map((h) => parseInt(h, 16))));
const base64ToHex = (b64: string): string => [...bytesOf(b64)].map((b) => b.toString(16).padStart(2, "0")).join("");
const md5Of = (header: string | null): string | null => (header ? base64ToHex(header) : null);

/** Azure's word for a failure is in a header, also where there is no body. */
function classify(status: number, code: string): AdapterErrorCode | undefined {
  // A wrong key and an expired SAS are both 403, as is a key that may not do this.
  if (code === "AuthenticationFailed" || code === "InvalidAuthenticationInfo" || code === "AccountIsDisabled" || code === "NoAuthenticationInformation") return "auth";
  if (code === "ServerBusy" || code === "OperationTimedOut") return "throttled";
  // Without its container a connection is wrong, not merely short of a file.
  if (code === "ContainerNotFound" || code === "ContainerBeingDeleted" || code === "InvalidResourceName") return "invalid";
  if (code === "Md5Mismatch") return "unavailable";
  return status === 503 ? "throttled" : undefined;
}

export class AzureBlobAdapter implements StorageAdapter {
  readonly provider = "azure-blob";
  readonly label: string;
  readonly capabilities = AZURE_CAPABILITIES;
  private readonly root: string;
  private readonly base: string;
  private readonly sas: [string, string][] | null;
  private key: Promise<CryptoKey> | null = null;

  constructor(
    private readonly cfg: AzureConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.label = cfg.label ?? `${cfg.account}/${cfg.container}`;
    this.root = trimSlashes(cfg.rootPath ?? "");
    this.base = `${cfg.url.replace(/\/+$/, "")}/${uriEncode(cfg.container, false)}`;
    this.sas = isSas(cfg.accountKey) ? [...new URLSearchParams(cfg.accountKey.replace(/^\?/, ""))] : null;
  }

  private keyFor(key: string): string {
    checkKey(this.provider, key);
    return this.root ? `${this.root}/${key}` : key;
  }

  private blobUrl(path: string, params: Record<string, string> = {}): URL {
    return this.withParams(new URL(`${this.base}/${uriEncode(checkKey(this.provider, path), true)}`), params);
  }

  private withParams(url: URL, params: Record<string, string>): URL {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    // URLSearchParams writes a space as `+`, which Azure takes for a plus.
    url.search = url.search.replace(/\+/g, "%20");
    return url;
  }

  private async send(method: string, url: URL, extra: Record<string, string> = {}, body?: Uint8Array): Promise<Response> {
    const headers: Record<string, string> = { ...extra, "x-ms-version": VERSION, "x-ms-date": this.now().toUTCString() };
    if (this.sas) this.withParams(url, Object.fromEntries(this.sas));
    else headers.authorization = `SharedKey ${this.cfg.account}:${await this.sign(method, url, headers, body?.byteLength ?? 0)}`;
    // Redirects are not followed: the key's signature, or the SAS, would go along.
    return this.fetchFn(url.toString(), { method, headers, redirect: "manual", ...(body ? { body: new Uint8Array(body) } : {}) });
  }

  private async sign(method: string, url: URL, headers: Record<string, string>, length: number): Promise<string> {
    const h = (name: string) => headers[name] ?? "";
    const own = Object.keys(headers).filter((k) => k.startsWith("x-ms-")).sort().map((k) => `${k}:${headers[k]!.replace(/\s+/g, " ").trim()}\n`).join("");
    const params = [...url.searchParams].map(([k, v]) => [k.toLowerCase(), v] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `\n${k}:${v}`).join("");
    const what = [method, "", "", length ? String(length) : "", h("content-md5"), h("content-type"), "", "", h("if-match"), h("if-none-match"), "", h("range")].join("\n");
    this.key ??= crypto.subtle.importKey("raw", bytesOf(this.cfg.accountKey) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", await this.key, new TextEncoder().encode(`${what}\n${own}/${this.cfg.account}${url.pathname}${params}`));
    return base64(new Uint8Array(signature));
  }

  private failed(what: string, res: Response): Promise<AdapterError> {
    const code = res.headers.get("x-ms-error-code") ?? "";
    return failure(this.provider, what, res, (status) => classify(status, code), () => code);
  }

  /** Azure answers 409 BlobAlreadyExists to a blob and 412 to a block list. */
  private async onlyNew(exclusive: boolean | undefined, send: (headers: Record<string, string>) => Promise<Response>): Promise<Response> {
    const res = await send(exclusive ? { "if-none-match": "*" } : {});
    if (!exclusive || (res.status !== 412 && !(res.status === 409 && res.headers.get("x-ms-error-code") === "BlobAlreadyExists"))) return res;
    await res.body?.cancel();
    throw nameTaken(this.provider);
  }

  private async write(path: string, body: Uint8Array, contentType: string, what: string, exclusive = false): Promise<StoredObject> {
    const md5 = hashOf("md5", body);
    const res = await this.onlyNew(exclusive, (only) => this.send("PUT", this.blobUrl(path), { "x-ms-blob-type": "BlockBlob", "content-type": contentType, "content-md5": hexToBase64(md5), ...only }, body));
    if (!res.ok) throw await this.failed(what, res);
    await res.body?.cancel();
    // Azure computes this one itself.
    return { path, providerChecksum: md5Of(res.headers.get("content-md5")), checksumKind: "md5", sizeBytes: body.byteLength };
  }

  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    return this.write(this.keyFor(key), body, contentType, "put", opts.exclusive);
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    return this.write(path, body, contentType, "overwrite");
  }

  /** Blocks, each checked by its MD5 as it arrives, and then a list that makes them the blob. Blocks never listed are dropped by Azure after a week. */
  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    const path = this.keyFor(key);
    const partBytes = Math.max(PART, Math.ceil(opts.sizeBytes / MAX_BLOCKS / MIB) * MIB);
    const whole = hasherFor("md5");
    // Ids of one length, new for each upload: two uploads of one name must not share blocks.
    const upload = crypto.randomUUID().slice(0, 8);
    const ids: string[] = [];
    let sent = 0;
    let done = false;
    return {
      partBytes,
      write: async (part) => {
        const id = btoa(`${upload}-${String(ids.length).padStart(6, "0")}`);
        const res = await this.send("PUT", this.blobUrl(path, { comp: "block", blockid: id }), { "content-md5": hexToBase64(hashOf("md5", part)) }, part);
        if (!res.ok) throw await this.failed("block", res);
        await res.body?.cancel();
        ids.push(id);
        whole.update(part);
        sent += part.byteLength;
      },
      complete: async () => {
        const md5 = whole.digest();
        const xml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids.map((i) => `<Latest>${i}</Latest>`).join("")}</BlockList>`;
        const res = await this.onlyNew(opts.exclusive, (only) => this.send("PUT", this.blobUrl(path, { comp: "blocklist" }), { "x-ms-blob-content-type": opts.contentType, "x-ms-blob-content-md5": hexToBase64(md5), ...only }, new TextEncoder().encode(xml)));
        if (!res.ok) throw await this.failed("complete upload", res);
        await res.body?.cancel();
        done = true;
        return { path, providerChecksum: md5, checksumKind: "md5", sizeBytes: sent, verified: true };
      },
      abort: async () => {
        if (done) await this.delete(path);
      },
    };
  }

  private blockId(u: OpenUpload, n: number): string {
    return btoa(`${u.ref.upload}-${String(n).padStart(6, "0")}`);
  }

  /** The numbers of the whole blocks Azure holds for this upload and has not put in a file yet. */
  private async blocks(u: OpenUpload): Promise<number[]> {
    const res = await this.send("GET", this.blobUrl(this.keyFor(u.key), { comp: "blocklist", blocklisttype: "uncommitted" }));
    // Without a block or a file there is nothing under the name at all.
    if (res.status === 404 && res.headers.get("x-ms-error-code") !== "ContainerNotFound") {
      await res.body?.cancel();
      return [];
    }
    if (!res.ok) throw await this.failed("list blocks", res);
    const xml = await res.text();
    const ids = new Map(elements(xml, "Block").map((b) => [text(b, "Name") ?? "", Number(text(b, "Size"))]));
    return Array.from({ length: partCount(u) }, (_, i) => i + 1).filter((n) => ids.get(this.blockId(u, n)) === partSize(u, n));
  }

  /**
   * Blocks under a name, put together at the end. A client is not let in by
   * itself: the SAS that may write a block may also replace the file, before
   * it is checked and after, for as long as it lasts.
   */
  readonly resumable: ResumableUploads = {
    // Blocks of 32 MiB: one and its copy have to fit in a Worker's 128 MB.
    maxBytes: 32 * MIB * MAX_BLOCKS,
    open: async (key, opts) => {
      this.keyFor(key);
      return {
        key, sizeBytes: opts.sizeBytes, contentType: opts.contentType,
        partBytes: Math.max(PART, Math.ceil(opts.sizeBytes / MAX_BLOCKS / MIB) * MIB),
        ref: { upload: crypto.randomUUID().slice(0, 8) },
      };
    },
    append: async (u, offset, part) => {
      const res = await this.send("PUT", this.blobUrl(this.keyFor(u.key), { comp: "block", blockid: this.blockId(u, offset / u.partBytes + 1) }), { "content-md5": hexToBase64(hashOf("md5", part)) }, part);
      if (!res.ok) throw await this.failed("block", res);
      await res.body?.cancel();
      return u;
    },
    held: async (u) => {
      const parts = await this.blocks(u);
      if (parts.length) return { ...heldFrom(u, parts), parts: null };
      const done = await this.head(this.keyFor(u.key));
      return { bytes: done?.sizeBytes === u.sizeBytes ? u.sizeBytes : 0, parts: null };
    },
    finish: async (u, sums) => {
      const path = this.keyFor(u.key);
      const parts = await this.blocks(u);
      const md5 = sums?.own ?? null;
      if (parts.length === partCount(u)) {
        const xml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${parts.map((n) => `<Latest>${this.blockId(u, n)}</Latest>`).join("")}</BlockList>`;
        const res = await this.onlyNew(u.exclusive, (only) => this.send("PUT", this.blobUrl(path, { comp: "blocklist" }), { "x-ms-blob-content-type": u.contentType, ...(md5 ? { "x-ms-blob-content-md5": hexToBase64(md5) } : {}), ...only }, new TextEncoder().encode(xml)));
        if (!res.ok) throw await this.failed("complete upload", res);
        await res.body?.cancel();
      } else if (parts.length) throw new AdapterError(this.provider, 400, `the container holds ${parts.length} of ${partCount(u)} blocks`, { code: "invalid" });
      const o = await this.head(path);
      if (o?.sizeBytes !== u.sizeBytes) throw new AdapterError(this.provider, 400, "upload is not finished", { code: "invalid" });
      // Azure keeps the whole's MD5 as it is told, but checked each block against its own as it came.
      return { ...o, ...(md5 !== null && o.providerChecksum === md5 ? { verified: true } : {}) };
    },
    // Blocks that no file took are dropped by Azure after a week; there is no call for it.
    // Blocks that were never put together go by themselves after a week.
    cancel: async (u) => (u.exclusive ? undefined : this.delete(this.keyFor(u.key))),
  };

  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const res = await this.send("GET", this.blobUrl(path), opts.range ? { range: rangeHeader(opts.range) } : {});
    if (res.status === 404 && res.headers.get("x-ms-error-code") !== "ContainerNotFound") {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("download", res);
    return rangedResponse(res, opts.range);
  }

  async find(key: string): Promise<StoredObject | null> {
    return this.head(this.keyFor(key));
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.send("HEAD", this.blobUrl(path));
    if (res.status === 404 && res.headers.get("x-ms-error-code") !== "ContainerNotFound") return null;
    if (!res.ok) throw await this.failed("head", res);
    // With a hierarchical namespace a folder is there as a blob too.
    if (res.headers.get("x-ms-resource-type") === "directory" || res.headers.get("x-ms-meta-hdi_isfolder") === "true") return null;
    const modified = Date.parse(res.headers.get("last-modified") ?? "");
    return { path, providerChecksum: md5Of(res.headers.get("content-md5")), checksumKind: "md5", sizeBytes: Number(res.headers.get("content-length") ?? 0), modifiedAt: Number.isFinite(modified) ? modified : null };
  }

  async delete(path: string): Promise<void> {
    const res = await this.send("DELETE", this.blobUrl(path));
    if (!res.ok && res.status !== 404) throw await this.failed("delete", res);
    await res.body?.cancel();
  }

  /** A copy inside the account, looked at, and then the old one goes. */
  async move(path: string, key: string): Promise<StoredObject | null> {
    const [from, target] = [await this.head(path), this.keyFor(key)];
    if (!from) return null;
    if (target === path) return from;
    const source = this.blobUrl(path);
    if (this.sas) this.withParams(source, Object.fromEntries(this.sas));
    const res = await this.send("PUT", this.blobUrl(target), { "x-ms-copy-source": source.toString() });
    if (!res.ok) throw await this.failed("copy", res);
    await res.body?.cancel();
    // Inside one account it is nearly always done at once; if not, it is asked for again later.
    let status = res.headers.get("x-ms-copy-status");
    for (let i = 0; status === "pending" && i < 10; i++) {
      await new Promise((r) => setTimeout(r, 500));
      status = (await this.send("HEAD", this.blobUrl(target))).headers.get("x-ms-copy-status");
    }
    const there = status === "success" ? await this.head(target) : null;
    if (there?.sizeBytes !== from.sizeBytes) throw new AdapterError(this.provider, 502, "the copy is not there yet, or is not whole", { code: "unavailable" });
    await this.delete(path);
    return there;
  }

  async list(opts: ListOptions = {}): Promise<ListPage> {
    const prefix = `${this.root ? `${this.root}/` : ""}${opts.prefix ?? ""}`;
    const url = this.withParams(new URL(this.base), {
      restype: "container",
      comp: "list",
      maxresults: String(Math.min(5000, Math.max(1, opts.limit ?? 5000))),
      ...(prefix ? { prefix } : {}),
      ...(opts.cursor ? { marker: opts.cursor } : {}),
    });
    const res = await this.send("GET", url);
    if (!res.ok) throw await this.failed("list", res);
    const xml = await res.text();
    const entries: FileEntry[] = [];
    for (const b of elements(xml, "Blob")) {
      const raw = /<Name(\s[^>]*)?>([\s\S]*?)<\/Name>/.exec(b);
      if (!raw || text(b, "ResourceType") === "directory") continue;
      const path = /encoded="?true/i.test(raw[1] ?? "") ? decodeURIComponent(raw[2]!) : decodeEntities(raw[2]!);
      const name = underRoot(this.root, path);
      if (!name || path.endsWith("/")) continue;
      const modified = Date.parse(text(b, "Last-Modified") ?? "");
      entries.push({ path, name, providerChecksum: md5Of(text(b, "Content-MD5")), checksumKind: "md5", sizeBytes: Number(text(b, "Content-Length") ?? 0), modifiedAt: Number.isFinite(modified) ? modified : null });
    }
    return { entries, cursor: text(xml, "NextMarker") || null };
  }

  /** Azure Storage has no quota to report. */
  async quota(): Promise<null> {
    return null;
  }
}
