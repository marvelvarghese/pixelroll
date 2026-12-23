import { checkKey, failure, rangedResponse, rangeHeader, trimSlashes, streamedRequest } from "./http.js";
import { sha256Hex, uriEncode } from "./sigv4.js";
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
  type Quota,
  type StorageAdapter,
  type StoredObject,
  type UploadOptions,
  type UploadSession,
  nameTaken,
  type PutOptions,
} from "./types.js";
import { PIECES_MAX_BYTES, inPieces } from "./pieces.js";
import { heldFrom, partCount, partSize, type OpenUpload, type ResumableUploads } from "./resumable.js";
import { elements, text } from "./xml.js";

// WebDAV adapter (RFC 4918) for Nextcloud, ownCloud, Synology, Koofr and other
// servers. They vary (risk PXH-D), so this keeps to what all of them do:
// PROPFIND, GET, PUT, DELETE, MKCOL and MOVE, with Basic auth over https.
//
// A server's ETag shows that a file changed, not what is in it. Nextcloud can
// hash what it wrote, and is asked to; elsewhere a copy is proven by reading it.

export interface WebDavConfig {
  /** The folder to work in, e.g. https://cloud.example.com/remote.php/dav/files/me */
  url: string;
  username: string;
  password: string;
  /** A folder under it for this connection. */
  rootPath?: string;
  label?: string;
}

const PART = 8 * 1024 * 1024;

export const WEBDAV_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "etag",
  // RFC 4331; a server without it reports nothing, and a cap can stand in.
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: false,
  maxPartBytes: PART,
  rateLimitHint: { requestsPerSecond: 10, concurrency: 3 },
};

const PROPS =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getetag/><d:getlastmodified/></d:prop></d:propfind>';
const QUOTA = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:quota-used-bytes/><d:quota-available-bytes/></d:prop></d:propfind>';

const unquote = (etag: string | null): string | null => etag?.replace(/^W\//, "").replace(/"/g, "") || null;

function classify(status: number): AdapterErrorCode | undefined {
  // A server may answer a wrong address by sending the browser to its sign-in page.
  if (status >= 300 && status < 400) return "invalid";
  if (status === 423) return "conflict";
  return undefined;
}

interface Found {
  /** The last part of its address, decoded. */
  name: string;
  folder: boolean;
  size: number;
  etag: string | null;
  modifiedAt: number | null;
}

interface WalkState {
  /** Folders still to list, as names under the root ending in `/`, or "". */
  todo: string[];
  /** How far into the last of them the previous page got. */
  skip: number;
}

/** Nextcloud and ownCloud 10: a person's files are here, and uploads in chunks go next to them. */
const NEXTCLOUD_RE = /^(https?:\/\/.+\/remote\.php\/dav)\/files\/([^/]+)(?=\/|$)/;
/** Nextcloud takes chunks numbered to 10,000, each of 5 MB to 5 GB but the last. */
const MAX_CHUNKS = 10_000;
const MIB = 1024 * 1024;

export class WebDavAdapter implements StorageAdapter {
  readonly provider = "webdav";
  readonly label: string;
  readonly capabilities = WEBDAV_CAPABILITIES;
  private readonly base: string;
  private readonly root: string;
  private readonly auth: string;
  private readonly made = new Set<string>();

  constructor(
    cfg: WebDavConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
  ) {
    this.base = cfg.url.replace(/\/+$/, "");
    this.root = trimSlashes(cfg.rootPath ?? "");
    this.label = cfg.label ?? new URL(cfg.url).host;
    this.auth = `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${cfg.username}:${cfg.password}`)))}`;
    this.resumable = NEXTCLOUD_RE.test(this.base) ? this.uploads : { ...this.uploads, maxBytes: PIECES_MAX_BYTES };
  }

  private failed(what: string, res: Response): Promise<AdapterError> {
    return failure(this.provider, what, res, classify);
  }

  /** `path` is under the server's folder, with the connection's root in it. */
  private urlOf(path: string): string {
    return path ? `${this.base}/${uriEncode(checkKey(this.provider, path), true)}` : this.base;
  }

  private pathFor(key: string): string {
    checkKey(this.provider, key);
    return this.root ? `${this.root}/${key}` : key;
  }

  /** Redirects are not followed: the password would go wherever they point. */
  private send(method: string, url: string, headers: Record<string, string> = {}, body?: BodyInit): Promise<Response> {
    const init: RequestInit = { method, redirect: "manual", headers: { ...headers, authorization: this.auth } };
    if (body !== undefined) init.body = body;
    return this.fetchFn(url, init);
  }

  private async propfind(url: string, depth: "0" | "1", body: string, what: string): Promise<string | null> {
    const res = await this.send("PROPFIND", url, { depth, "content-type": "application/xml; charset=utf-8" }, body);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (res.status !== 207) throw await this.failed(what, res);
    return res.text();
  }

  /** What a 207 describes. A folder's own entry is the one with the shortest address. */
  private parse(xml: string): { self: Found; children: Found[] } | null {
    const all = elements(xml, "response").map((r) => {
      // Properties a server lacks come in a propstat of their own, with a 404.
      const ok = elements(r, "propstat").filter((p) => / 200/.test(text(p, "status") ?? "")).join("");
      let href = text(r, "href") ?? "";
      try {
        href = decodeURIComponent(new URL(href, "http://x").pathname);
      } catch {
        // Kept as sent: a server that does not encode a stray `%`.
      }
      const path = href.replace(/\/+$/, "");
      const modified = Date.parse(text(ok, "getlastmodified") ?? "");
      const found: Found = {
        name: path.slice(path.lastIndexOf("/") + 1),
        folder: elements(elements(ok, "resourcetype")[0] ?? "", "collection").length > 0,
        size: Number(text(ok, "getcontentlength") ?? 0),
        etag: unquote(text(ok, "getetag")),
        modifiedAt: Number.isFinite(modified) ? modified : null,
      };
      return { path, found };
    });
    if (all.length === 0) return null;
    const self = all.reduce((a, b) => (b.path.length < a.path.length ? b : a));
    return { self: self.found, children: all.filter((e) => e !== self).map((e) => e.found) };
  }

  private stored(path: string, f: Found): StoredObject {
    return { path, providerChecksum: f.etag, checksumKind: "etag", sizeBytes: f.size, modifiedAt: f.modifiedAt };
  }

  /** Makes the folders a file goes in; one that is there already answers 405. */
  private async ensureFolders(path: string): Promise<void> {
    const parts = path.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (this.made.has(dir)) continue;
      const res = await this.send("MKCOL", this.urlOf(dir));
      // Some servers answer 409 or 403 for one that exists, so look before giving up.
      if (!res.ok && res.status !== 405) {
        const err = await this.failed("create folder", res);
        const there = err.code === "auth" ? null : await this.propfind(this.urlOf(dir), "0", PROPS, "create folder").catch(() => null);
        if (!there) throw err;
      } else await res.body?.cancel();
      this.made.add(dir);
    }
  }

  /** What is there after a write: from the answer when it says, else asked for. */
  private async written(path: string, res: Response, sizeBytes: number, sha256: string): Promise<StoredObject> {
    const etag = unquote(res.headers.get("etag"));
    const hash = res.headers.get("x-hash-sha256");
    await res.body?.cancel();
    const base = etag ? { path, providerChecksum: etag, checksumKind: "etag" as const, sizeBytes } : await this.head(path);
    if (!base) throw new AdapterError(this.provider, 502, "the file is not there after the upload", { code: "unavailable" });
    if (hash && hash.toLowerCase() !== sha256) throw new AdapterError(this.provider, 502, "the server stored other bytes", { code: "unavailable" });
    return { ...base, sha256, ...(hash ? { verified: true } : {}) };
  }

  private async write(path: string, body: Uint8Array, contentType: string, what: string, exclusive = false): Promise<StoredObject> {
    const sha256 = await sha256Hex(body);
    const put = () => this.send("PUT", this.urlOf(path), { "content-type": contentType, "x-hash": "sha256", ...(exclusive ? { "if-none-match": "*" } : {}) }, new Uint8Array(body));
    let res = await put();
    // 409 is the standard's "no such folder"; some servers say 404 or 403.
    if (res.status === 409 || res.status === 404 || res.status === 403) {
      await res.body?.cancel();
      await this.ensureFolders(path);
      res = await put();
    }
    if (exclusive && res.status === 412) {
      await res.body?.cancel();
      throw nameTaken(this.provider);
    }
    if (!res.ok) throw await this.failed(what, res);
    return this.written(path, res, body.byteLength, sha256);
  }

  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    return this.write(this.pathFor(key), body, contentType, "upload", opts.exclusive);
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    return this.write(path, body, contentType, "overwrite");
  }

  /**
   * One streamed PUT of the whole file, to a temporary name beside it that is
   * moved into place at the end: a cut connection never leaves half a photo
   * under the real name.
   */
  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    const path = this.pathFor(key);
    await this.ensureFolders(path);
    const slash = path.lastIndexOf("/") + 1;
    const temp = opts.scratch ? this.pathFor(opts.scratch) : `${path.slice(0, slash)}.pixelroll-upload-${crypto.randomUUID().slice(0, 13)}`;
    const upload = streamedRequest(
      opts.sizeBytes,
      (body) => this.fetchFn(this.urlOf(temp), { method: "PUT", redirect: "manual", headers: { authorization: this.auth, "content-type": opts.contentType }, body, duplex: "half" } as RequestInit),
      async (res) => (res.ok ? null : this.failed("upload", res)),
    );
    let sent = 0;

    return {
      partBytes: PART,
      write: async (part) => {
        await upload.write(part);
        sent += part.byteLength;
      },
      complete: async () => {
        await (await upload.finish()).body?.cancel();
        const there = await this.head(temp);
        if (there?.sizeBytes !== sent) throw new AdapterError(this.provider, 502, `the server kept ${there?.sizeBytes ?? 0} of ${sent} bytes`, { code: "unavailable" });
        const res = await this.send("MOVE", this.urlOf(temp), { destination: this.urlOf(path), overwrite: opts.exclusive ? "F" : "T" });
        if (opts.exclusive && res.status === 412) {
          await res.body?.cancel();
          throw nameTaken(this.provider);
        }
        if (!res.ok) throw await this.failed("finish upload", res);
        await res.body?.cancel();
        const done = await this.head(path);
        if (!done) throw new AdapterError(this.provider, 502, "the file is not there after the upload", { code: "unavailable" });
        return done;
      },
      abort: async () => {
        await upload.abort();
        await this.delete(temp);
      },
    };
  }

  /** `uploads`, with the limit this server has. */
  readonly resumable: ResumableUploads;

  private readonly pieces = inPieces(this, async (dir) => {
    await this.delete(this.pathFor(dir));
    this.made.delete(this.pathFor(dir));
  });

  private chunkFolder(u: OpenUpload, rest = ""): string {
    const m = NEXTCLOUD_RE.exec(this.base);
    if (!m || !/^pixelroll-[0-9a-f-]{36}$/.test(u.ref.chunks ?? "")) throw new AdapterError(this.provider, 400, "not an upload in chunks", { code: "invalid" });
    return `${m[1]}/uploads/${m[2]}/${u.ref.chunks}${rest}`;
  }

  /** The numbers of the whole chunks that are there; null when the upload is gone, as it is after a day of nothing. */
  private async chunks(u: OpenUpload): Promise<number[] | null> {
    const xml = await this.propfind(this.chunkFolder(u), "1", PROPS, "list chunks");
    if (xml === null) return null;
    return (this.parse(xml)?.children ?? []).filter((c) => /^\d{5}$/.test(c.name) && c.size === partSize(u, Number(c.name))).map((c) => Number(c.name));
  }

  /**
   * On Nextcloud, chunks that the server puts together itself. It forgets an
   * upload after 24 hours without a chunk; then it starts again. Other servers
   * have no standard way to write a part of a file, so there the parts are kept
   * as files until the last one is there.
   */
  private readonly uploads: ResumableUploads = {
    // Chunks of 32 MiB: one and its copy have to fit in a Worker's 128 MB.
    maxBytes: 32 * MIB * MAX_CHUNKS,
    open: async (key, opts) => {
      const path = this.pathFor(key);
      if (NEXTCLOUD_RE.test(this.base)) {
        const u: OpenUpload = {
          key, sizeBytes: opts.sizeBytes, contentType: opts.contentType,
          partBytes: Math.max(PART, Math.ceil(opts.sizeBytes / MAX_CHUNKS / MIB) * MIB),
          ref: { chunks: `pixelroll-${crypto.randomUUID()}` },
        };
        await this.ensureFolders(path);
        const res = await this.send("MKCOL", this.chunkFolder(u), { destination: this.urlOf(path) });
        await res.body?.cancel();
        if (res.ok) return u;
        if (res.status === 401) throw new AdapterError(this.provider, 401, "start upload failed (401)");
      }
      if (opts.sizeBytes > this.pieces.maxBytes) throw new AdapterError(this.provider, 413, "this server takes no file over 2 GB", { code: "invalid" });
      return this.pieces.open(key, opts);
    },
    append: async (u, offset, part) => {
      if (u.ref.pieces) return this.pieces.append(u, offset, part);
      const n = String(offset / u.partBytes + 1).padStart(5, "0");
      const res = await this.send("PUT", this.chunkFolder(u, `/${n}`), { destination: this.urlOf(this.pathFor(u.key)), "oc-total-length": String(u.sizeBytes) }, new Uint8Array(part));
      if (!res.ok) throw await this.failed("chunk", res);
      await res.body?.cancel();
      return u;
    },
    held: async (u) => {
      if (u.ref.pieces) return this.pieces.held(u);
      const have = await this.chunks(u);
      if (have) return { ...heldFrom(u, have), parts: null };
      return (await this.find(u.key))?.sizeBytes === u.sizeBytes ? { bytes: u.sizeBytes, parts: null } : null;
    },
    finish: async (u) => {
      if (u.ref.pieces) return this.pieces.finish(u);
      const have = await this.chunks(u);
      if (have && have.length < partCount(u)) throw new AdapterError(this.provider, 400, `the server holds ${have.length} of ${partCount(u)} chunks`, { code: "invalid" });
      if (have) {
        const res = await this.send("MOVE", this.chunkFolder(u, "/.file"), { destination: this.urlOf(this.pathFor(u.key)), overwrite: u.exclusive ? "F" : "T", "oc-total-length": String(u.sizeBytes) });
        if (u.exclusive && res.status === 412) {
          await res.body?.cancel();
          throw nameTaken(this.provider);
        }
        if (!res.ok) throw await this.failed("finish upload", res);
        await res.body?.cancel();
      }
      const o = await this.find(u.key);
      if (!o) throw new AdapterError(this.provider, 404, "the file is not there after the upload");
      return o;
    },
    cancel: async (u) => {
      if (u.ref.pieces) return this.pieces.cancel(u);
      const res = await this.send("DELETE", this.chunkFolder(u));
      if (!res.ok && res.status !== 404) throw await this.failed("abort upload", res);
      await res.body?.cancel();
      if (!u.exclusive) await this.delete(this.pathFor(u.key));
    },
  };

  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const res = await this.send("GET", this.urlOf(path), opts.range ? { range: rangeHeader(opts.range) } : {});
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("download", res);
    return rangedResponse(res, opts.range);
  }

  async find(key: string): Promise<StoredObject | null> {
    return this.head(this.pathFor(key));
  }

  async head(path: string): Promise<StoredObject | null> {
    const xml = await this.propfind(this.urlOf(path), "0", PROPS, "metadata");
    const f = xml === null ? null : this.parse(xml);
    return f && !f.self.folder ? this.stored(path, f.self) : null;
  }

  async delete(path: string): Promise<void> {
    const res = await this.send("DELETE", this.urlOf(path));
    if (!res.ok && res.status !== 404) throw await this.failed("delete", res);
    await res.body?.cancel();
  }

  async move(path: string, key: string): Promise<StoredObject | null> {
    const target = this.pathFor(key);
    if (target === path || !(await this.head(path))) return this.head(path);
    await this.ensureFolders(target);
    const res = await this.send("MOVE", this.urlOf(path), { destination: this.urlOf(target), overwrite: "T" });
    if (!res.ok) throw await this.failed("move", res);
    await res.body?.cancel();
    const there = await this.head(target);
    if (!there) throw new AdapterError(this.provider, 502, "the file is not there after the move", { code: "unavailable" });
    return there;
  }

  /** Folder by folder, as many servers refuse `Depth: infinity`. The cursor holds the folders still to come. */
  async list(opts: ListOptions = {}): Promise<ListPage> {
    const prefix = opts.prefix ?? "";
    let state: WalkState;
    if (opts.cursor) {
      try {
        state = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(opts.cursor), (c) => c.charCodeAt(0)))) as WalkState;
      } catch {
        throw new AdapterError(this.provider, 400, "invalid cursor", { code: "invalid" });
      }
    } else state = { todo: [prefix.slice(0, prefix.lastIndexOf("/") + 1)], skip: 0 };

    const at = state.todo[state.todo.length - 1];
    if (at === undefined) return { entries: [], cursor: null };
    const dir = trimSlashes(`${this.root}/${at}`);
    const xml = await this.propfind(`${this.urlOf(dir)}/`, "1", PROPS, "list");
    const all = (xml === null ? null : this.parse(xml))?.children ?? [];
    all.sort((a, b) => (a.name < b.name ? -1 : 1));
    const page = all.slice(state.skip, opts.limit ? state.skip + opts.limit : undefined);
    const entries: FileEntry[] = [];
    const folders: string[] = [];
    for (const f of page) {
      const name = `${at}${f.name}`;
      if (f.folder) folders.push(`${name}/`);
      else if (name.startsWith(prefix)) entries.push({ ...this.stored(`${dir ? `${dir}/` : ""}${f.name}`, f), name });
    }
    const done = state.skip + page.length >= all.length;
    // Its own folders go under it, so that it stays last until it is done.
    const rest = state.todo.slice(0, -1).concat(folders, done ? [] : [at]);
    const next: WalkState = { todo: rest, skip: done ? 0 : state.skip + page.length };
    return { entries, cursor: rest.length ? btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(next)))) : null };
  }

  async quota(): Promise<Quota> {
    const xml = await this.propfind(this.base, "0", QUOTA, "quota");
    const read = (name: string): number | null => {
      const v = xml === null ? null : text(xml, name);
      return v !== null && /^-?\d+$/.test(v) ? Number(v) : null;
    };
    const used = read("quota-used-bytes");
    const free = read("quota-available-bytes");
    // Nextcloud says -1, -2 or -3 for a limit it does not know or does not have.
    return { usedBytes: used, totalBytes: used !== null && free !== null && free >= 0 ? used + free : null };
  }
}
