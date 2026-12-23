import { checkKey, rangedResponse, rangeHeader, retryAfterMs, streamedRequest } from "./http.js";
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
import { inPieces } from "./pieces.js";
import type { ResumableUploads } from "./resumable.js";

// pCloud adapter (https://docs.pcloud.com). A file's `path` is its fileid; keys
// become folders and names under PixelRoll's folder. Every answer is a 200 with
// a `result`: 0, or the number of what went wrong.
//
// pCloud signs in a connection, not a request: once a connection is signed in,
// the credentials of later requests on it are ignored and the first account's
// are used. A Worker's connections are shared, so without care one customer's
// request could act on another's account. `logout` with every call ends the
// earlier sign-in before the new one is read (docs: Global parameters).
//
// Its change list (`diff`) does not say what moving or renaming reports, and
// resumable uploads are not documented, so neither is used.

export interface PCloudConfig {
  accessToken: string;
  /** Where the account's data is: api.pcloud.com (United States) or eapi.pcloud.com (Europe). */
  host: string;
  /** Id of PixelRoll's folder. */
  folderId: string;
  /** `full` also lists and reads what is outside that folder. */
  access?: "app" | "full";
  label?: string;
}

export const PCLOUD_HOSTS = ["api.pcloud.com", "eapi.pcloud.com"];
const PART = 8 * 1024 * 1024;
const ID_RE = /^\d{1,20}$/;
const FIELDS = "fileid,folderid,parentfolderid,name,size,modified,isfolder,contents";

export const PCLOUD_CAPABILITIES: AdapterCapabilities = {
  // Both regions report SHA-1; only one of them MD5, and only the other SHA-256.
  checksumKind: "sha1",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: false,
  maxPartBytes: PART,
  // pCloud names no limit.
  rateLimitHint: { requestsPerSecond: 5, concurrency: 3 },
};

interface Meta {
  fileid?: number;
  folderid?: number;
  parentfolderid?: number;
  name?: string;
  size?: number;
  modified?: string;
  isfolder?: boolean;
  contents?: Meta[];
}

type Answer = { result: number; metadata?: Meta | Meta[]; sha1?: string; hosts?: string[]; path?: string; quota?: number; usedquota?: number };

/** docs: Errors. 1xxx we asked wrongly, 2xxx it cannot be done, 4xxx too much, 5xxx their trouble. */
function codeOf(result: number): AdapterErrorCode {
  // 2094, an access token that is no longer good, is not in the list but is what is answered.
  if (result === 1000 || result === 2000 || result === 2094) return "auth";
  if (result === 2003) return "scope";
  if (result === 2008) return "quota";
  if (result === 2002 || result === 2005 || result === 2009) return "not_found";
  if (result === 2041 || (result >= 5000 && result < 6000)) return "unavailable";
  if (result >= 4000 && result < 5000) return "throttled";
  return "invalid";
}

/** The account's API server, and nothing else: the token is sent there. */
export function pcloudHost(host: string): string {
  if (!PCLOUD_HOSTS.includes(host)) throw new AdapterError("pcloud", 400, "not a pCloud API server", { code: "invalid" });
  return host;
}

async function answerOf(what: string, res: Response): Promise<Answer> {
  if (!res.ok) {
    await res.body?.cancel();
    throw new AdapterError("pcloud", res.status, `${what} failed (${res.status})`, { retryAfterMs: retryAfterMs(res) });
  }
  const a = (await res.json().catch(() => null)) as Answer | null;
  if (typeof a?.result !== "number") throw new AdapterError("pcloud", 502, `${what} returned no result`);
  if (a.result !== 0) throw new AdapterError("pcloud", res.status, `${what} failed (result ${a.result})`, { code: codeOf(a.result) });
  return a;
}

/** In the body and not in the address, which ends up in logs. */
const signedIn = (token: string, params: Record<string, string>): Record<string, string> => ({ logout: "1", access_token: token, ...params });

function call(fetchFn: FetchFn, host: string, token: string, method: string, params: Record<string, string>): Promise<Answer> {
  return fetchFn(`https://${pcloudHost(host)}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(signedIn(token, params)).toString(),
  }).then((res) => answerOf(method, res));
}

interface Walk {
  todo: { id: string; name: string }[];
  skip: number;
}

export class PCloudAdapter implements StorageAdapter {
  readonly provider = "pcloud";
  readonly label: string;
  readonly capabilities = PCLOUD_CAPABILITIES;
  /** Folder ids by their path under PixelRoll's folder. */
  private readonly folders = new Map<string, string>();

  constructor(
    private readonly cfg: PCloudConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
  ) {
    pcloudHost(cfg.host);
    this.label = cfg.label ?? `pcloud:${cfg.folderId}`;
    this.folders.set("", this.checkId(cfg.folderId));
  }

  private api(method: string, params: Record<string, string>): Promise<Answer> {
    return call(this.fetchFn, this.cfg.host, this.cfg.accessToken, method, params);
  }

  /** The answer, or null when what was asked about is not there. */
  private async find404(method: string, params: Record<string, string>): Promise<Answer | null> {
    return this.api(method, params).catch((err: unknown) => {
      if (err instanceof AdapterError && err.code === "not_found") return null;
      throw err;
    });
  }

  private checkId(path: string): string {
    if (!ID_RE.test(path)) throw new AdapterError(this.provider, 400, "invalid pCloud file id", { code: "invalid" });
    return path;
  }

  private stored(m: Meta, sha1: string | null): StoredObject {
    const modified = Date.parse(m.modified ?? "");
    return { path: String(m.fileid), providerChecksum: sha1, checksumKind: "sha1", sizeBytes: m.size ?? 0, modifiedAt: Number.isFinite(modified) ? modified : null };
  }

  private split(key: string): { dir: string; name: string } {
    checkKey(this.provider, key);
    // A quote cannot be told apart from its escape in the form pCloud reads names from.
    if (/[\\"]/.test(key)) throw new AdapterError(this.provider, 400, "pCloud takes no name with a backslash or a quote", { code: "invalid" });
    const at = key.lastIndexOf("/");
    return { dir: key.slice(0, Math.max(0, at)), name: key.slice(at + 1) };
  }

  private async folder(dir: string): Promise<string> {
    const known = this.folders.get(dir);
    if (known) return known;
    const { dir: up, name } = this.split(dir);
    const m = (await this.api("createfolderifnotexists", { folderid: await this.folder(up), name })).metadata as Meta;
    this.folders.set(dir, String(m.folderid));
    return String(m.folderid);
  }

  private async existingFolder(dir: string): Promise<string | null> {
    const known = this.folders.get(dir);
    if (known) return known;
    const { dir: up, name } = this.split(dir);
    const parent = await this.existingFolder(up);
    const found = parent === null ? undefined : (await this.contents(parent, { nofiles: "1" }))?.find((m) => m.isfolder && m.name === name);
    if (!found) return null;
    this.folders.set(dir, String(found.folderid));
    return String(found.folderid);
  }

  private async contents(folderid: string, extra: Record<string, string> = {}): Promise<Meta[] | null> {
    const a = await this.find404("listfolder", { folderid, filtermeta: FIELDS, ...extra });
    return a && ((a.metadata as Meta | undefined)?.contents ?? []);
  }

  /** The upload form around a file: its parameters have to come before it. */
  private form(folder: string, name: string, contentType: string, exclusive = false): { type: string; head: Uint8Array; tail: Uint8Array } {
    const boundary = `pixelroll${crypto.randomUUID().replace(/-/g, "")}`;
    // A connection that breaks leaves no half a photo.
    const fields = Object.entries(signedIn(this.cfg.accessToken, { folderid: folder, nopartial: "1", ...(exclusive ? { renameifexists: "1" } : {}) })).map(([k, v]) => `--${boundary}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
    const enc = new TextEncoder();
    return {
      type: `multipart/form-data; boundary=${boundary}`,
      head: enc.encode(`${fields.join("")}--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: ${contentType.replace(/[^\w.+/;= -]/g, "")}\r\n\r\n`),
      tail: enc.encode(`\r\n--${boundary}--\r\n`),
    };
  }

  private async uploaded(res: Response, name: string, exclusive = false): Promise<StoredObject> {
    const m = ((await answerOf("upload", res)).metadata as Meta[] | undefined)?.[0];
    if (!m?.fileid) throw new AdapterError(this.provider, 502, "upload returned no file");
    if (m.name !== undefined && m.name.normalize("NFC") !== name.normalize("NFC")) {
      await this.delete(String(m.fileid)).catch(() => undefined);
      // pCloud cannot refuse a name that is taken, but it can give ours another.
      if (exclusive) throw nameTaken(this.provider);
      throw new AdapterError(this.provider, 502, "pCloud kept the file under another name", { code: "invalid" });
    }
    const done = await this.head(String(m.fileid));
    if (!done) throw new AdapterError(this.provider, 502, "the file is not there after the upload", { code: "unavailable" });
    return done;
  }

  private async send(folder: string, name: string, body: Uint8Array, contentType: string, exclusive = false): Promise<StoredObject> {
    const f = this.form(folder, name, contentType, exclusive);
    const all = new Uint8Array(f.head.byteLength + body.byteLength + f.tail.byteLength);
    all.set(f.head);
    all.set(body, f.head.byteLength);
    all.set(f.tail, f.head.byteLength + body.byteLength);
    return this.uploaded(await this.fetchFn(`https://${this.cfg.host}/uploadfile`, { method: "POST", headers: { "content-type": f.type }, body: all }), name, exclusive);
  }

  /** A file of the same name is replaced and keeps its id. */
  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    const { dir, name } = this.split(key);
    return this.send(await this.folder(dir), name, body, contentType, opts.exclusive);
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    const m = (await this.api("stat", { fileid: this.checkId(path) })).metadata as Meta;
    const done = await this.send(String(m.parentfolderid), m.name ?? "", body, contentType);
    if (done.path !== path) throw new AdapterError(this.provider, 409, "the file was moved while it was being replaced", { code: "conflict" });
    return done;
  }

  /** One streamed request with the whole file. pCloud keeps nothing of one that breaks off. */
  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    const { dir, name } = this.split(key);
    const f = this.form(await this.folder(dir), name, opts.contentType, opts.exclusive);
    const upload = streamedRequest(
      f.head.byteLength + opts.sizeBytes + f.tail.byteLength,
      (body) => this.fetchFn(`https://${this.cfg.host}/uploadfile`, { method: "POST", headers: { "content-type": f.type }, body, duplex: "half" } as RequestInit),
      async (res) => (res.ok ? null : answerOf("upload", res).then(() => null, (e: Error) => e)),
    );
    await upload.write(f.head);
    let sent = 0;
    let done: StoredObject | null = null;
    return {
      partBytes: PART,
      write: async (part) => {
        await upload.write(part);
        sent += part.byteLength;
      },
      complete: async () => {
        if (sent !== opts.sizeBytes) throw new AdapterError(this.provider, 400, "fewer bytes than were announced", { code: "invalid" });
        await upload.write(f.tail);
        return (done = await this.uploaded(await upload.finish(), name, opts.exclusive));
      },
      abort: async () => {
        if (done) return this.delete(done.path);
        await upload.abort();
      },
    };
  }

  /** pCloud documents no upload that goes on after a break, so the parts are files until the last one is there. */
  readonly resumable: ResumableUploads = inPieces(this, async (dir) => {
    const id = await this.existingFolder(dir);
    if (id === null) return;
    await this.find404("deletefolderrecursive", { folderid: id });
    for (const known of [...this.folders.keys()]) if (known === dir || known.startsWith(`${dir}/`)) this.folders.delete(known);
  });

  /** pCloud gives an address on one of its file servers, which needs no token. */
  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const range: Record<string, string> = opts.range ? { range: rangeHeader(opts.range) } : {};
    const link = await this.find404("getfilelink", { fileid: this.checkId(path) });
    if (!link) return null;
    const host = link.hosts?.[0] ?? "";
    if (!/^[a-z0-9.-]+\.pcloud\.com$/.test(host) || !link.path?.startsWith("/")) throw new AdapterError(this.provider, 502, "download returned no address");
    const res = await this.fetchFn(`https://${host}${link.path}`, { headers: range });
    if (!res.ok) {
      await res.body?.cancel();
      throw new AdapterError(this.provider, res.status, `download failed (${res.status})`, { code: "unavailable", retryAfterMs: retryAfterMs(res) });
    }
    return rangedResponse(res, opts.range);
  }

  async head(path: string): Promise<StoredObject | null> {
    const a = await this.find404("checksumfile", { fileid: this.checkId(path) });
    return a && this.stored(a.metadata as Meta, a.sha1 ?? null);
  }

  async find(key: string): Promise<StoredObject | null> {
    const { dir, name } = this.split(key);
    const folder = await this.existingFolder(dir);
    const m = folder === null ? undefined : (await this.contents(folder))?.find((x) => !x.isfolder && x.name === name);
    return m ? this.head(String(m.fileid)) : null;
  }

  async delete(path: string): Promise<void> {
    await this.find404("deletefile", { fileid: this.checkId(path) });
  }

  async move(path: string, key: string): Promise<StoredObject | null> {
    const { dir, name } = this.split(key);
    if (!(await this.find404("stat", { fileid: this.checkId(path) }))) return null;
    await this.api("renamefile", { fileid: path, tofolderid: await this.folder(dir), toname: name });
    return this.head(path);
  }

  /** Folder by folder; a listing carries no checksum. */
  async list(opts: ListOptions = {}): Promise<ListPage> {
    const prefix = opts.prefix ?? "";
    const full = this.cfg.access === "full";
    let walk: Walk;
    if (opts.cursor) {
      try {
        walk = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(opts.cursor), (c) => c.charCodeAt(0)))) as Walk;
      } catch {
        throw new AdapterError(this.provider, 400, "invalid cursor", { code: "invalid" });
      }
    } else {
      walk = { todo: [{ id: full ? "0" : this.cfg.folderId, name: "" }], skip: 0 };
      const dir = prefix.slice(0, Math.max(0, prefix.lastIndexOf("/")));
      if (dir && !full) {
        const id = await this.existingFolder(dir);
        if (id === null) return { entries: [], cursor: null };
        walk.todo = [{ id, name: `${dir}/` }];
      }
    }
    const at = walk.todo.pop();
    if (!at) return { entries: [], cursor: null };
    // What others share with the account is theirs. A folder removed since it was seen has nothing.
    const all = ((await this.contents(this.checkId(at.id), { noshares: "1" })) ?? []).sort((a, b) => ((a.name ?? "") < (b.name ?? "") ? -1 : 1));
    const page = all.slice(walk.skip, opts.limit ? walk.skip + opts.limit : undefined);
    const entries: FileEntry[] = [];
    const folders: Walk["todo"] = [];
    for (const m of page) {
      const name = `${at.name}${m.name ?? ""}`;
      // Our own folder's files are named from it, wherever it is.
      if (m.isfolder) folders.push({ id: String(m.folderid), name: String(m.folderid) === this.cfg.folderId ? "" : `${name}/` });
      else if (name.startsWith(prefix)) entries.push({ ...this.stored(m, null), name });
    }
    const done = walk.skip + page.length >= all.length;
    const next: Walk = { todo: [...walk.todo, ...folders, ...(done ? [] : [at])], skip: done ? 0 : walk.skip + page.length };
    return { entries, cursor: next.todo.length ? btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(next)))) : null };
  }

  async quota(): Promise<Quota | null> {
    const u = await this.api("userinfo", {});
    return { usedBytes: u.usedquota ?? null, totalBytes: u.quota ?? null };
  }
}

/** PixelRoll's folder in the root of a pCloud, made or found; returns its id. */
export async function createPCloudFolder(accessToken: string, host: string, name: string, fetchFn: FetchFn = defaultFetch): Promise<string> {
  const a = await call(fetchFn, host, accessToken, "createfolderifnotexists", { folderid: "0", name });
  return String((a.metadata as Meta).folderid);
}
