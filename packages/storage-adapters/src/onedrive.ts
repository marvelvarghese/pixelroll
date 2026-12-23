import { checkKey, failure, rangedResponse, rangeHeader } from "./http.js";
import { uriEncode } from "./sigv4.js";
import {
  AdapterError,
  defaultFetch,
  type AdapterCapabilities,
  type AdapterErrorCode,
  type ChangePage,
  type FetchFn,
  type FileEntry,
  type GetOptions,
  type ListOptions,
  type ListPage,
  type Quota,
  type Removed,
  type StorageAdapter,
  type StoredObject,
  type UploadOptions,
  type UploadSession,
  type PutOptions,
} from "./types.js";
import type { OpenUpload, ResumableUploads } from "./resumable.js";

// OneDrive adapter over Microsoft Graph v1.0, for personal and for work or
// school accounts. A file's `path` is its driveItem id, which survives a
// rename and is how the change list names what was deleted.
//
// Files go to the app's own folder (Apps/<app name>), under the
// Files.ReadWrite.AppFolder permission. With full access (Files.Read beside
// it) the rest of the drive is listed and read too, never written.

export interface OneDriveConfig {
  accessToken: string;
  access?: "app" | "full";
  label?: string;
}

const GRAPH = "https://graph.microsoft.com/v1.0";
const DRIVE = `${GRAPH}/me/drive`;
const APP = `${DRIVE}/special/approot`;
/** Fragments are multiples of 320 KiB and under 60 MiB. */
const PART = 32 * 320 * 1024;
/** What a browser sends at a time: the most that is still under 60 MiB, in whole parts. */
const DIRECT_FRAGMENT = 5 * PART;
const ID_RE = /^[A-Za-z0-9!_.-]{1,256}$/;
const SELECT = "$select=id,name,size,file,folder,parentReference,lastModifiedDateTime";

export const ONEDRIVE_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "quickxor",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: true,
  maxPartBytes: PART,
  rateLimitHint: { requestsPerSecond: 8, concurrency: 4 },
};

interface Item {
  id: string;
  name?: string;
  size?: number;
  file?: { hashes?: { quickXorHash?: string } };
  folder?: object;
  root?: object;
  deleted?: object;
  parentReference?: { id?: string };
  lastModifiedDateTime?: string;
}

interface Page {
  value: Item[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

/** A folder still to be listed, and the name its files get in front. */
interface Todo {
  id: string;
  name: string;
}

const errorCode = (body: string): string => {
  try {
    return String((JSON.parse(body) as { error?: { code?: unknown } }).error?.code ?? "");
  } catch {
    return "";
  }
};

function classify(status: number, body: string): AdapterErrorCode | undefined {
  const code = errorCode(body);
  if (code === "quotaLimitReached" || code === "insufficientStorage") return "quota";
  if (code === "activityLimitReached" || status === 509) return "throttled";
  if (status === 410) return "cursor_expired";
  if (status === 423) return "conflict";
  // Graph asks to slow down with 503 as well as 429, and then says how long.
  return status === 503 && code === "serviceNotAvailable" ? "throttled" : undefined;
}

const encodeCursor = (v: unknown): string => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));
const decodeCursor = (s: string): unknown => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))));

export class OneDriveAdapter implements StorageAdapter {
  readonly provider = "onedrive";
  readonly label: string;
  readonly capabilities = ONEDRIVE_CAPABILITIES;
  private appFolder: Promise<string> | null = null;
  /** Folder id to the name its files get in front: "" for our folder and for the top of the drive. */
  private readonly prefixes = new Map<string, string>();

  constructor(
    private readonly cfg: OneDriveConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
  ) {
    this.label = cfg.label ?? "onedrive";
  }

  private failed(what: string, res: Response): Promise<AdapterError> {
    return failure(this.provider, what, res, classify, errorCode);
  }

  /** Links and cursors come back from outside; the token goes to Graph only. */
  private call(url: string, init: RequestInit = {}): Promise<Response> {
    if (!url.startsWith(`${GRAPH}/`)) throw new AdapterError(this.provider, 400, "not a Microsoft Graph address", { code: "invalid" });
    return this.fetchFn(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${this.cfg.accessToken}` } });
  }

  private itemUrl(id: string): string {
    if (!ID_RE.test(id)) throw new AdapterError(this.provider, 400, "invalid item id", { code: "invalid" });
    return `${DRIVE}/items/${encodeURIComponent(id)}`;
  }

  /** `approot:/a/b.jpg:`, with each name percent-encoded. */
  private keyUrl(key: string): string {
    return `${APP}:/${uriEncode(checkKey(this.provider, key), true)}:`;
  }

  private stored(i: Item): StoredObject {
    const modified = Date.parse(i.lastModifiedDateTime ?? "");
    return {
      path: i.id,
      providerChecksum: i.file?.hashes?.quickXorHash ?? null,
      checksumKind: "quickxor",
      sizeBytes: i.size ?? 0,
      modifiedAt: Number.isFinite(modified) ? modified : null,
    };
  }

  private async write(base: string, body: Uint8Array, contentType: string, what: string, isNew: boolean, exclusive = false): Promise<StoredObject> {
    // Graph documents no way to say it for a file sent in one request, and a session takes one of any size but none.
    if (body.byteLength > PART || (exclusive && body.byteLength > 0)) {
      const s = await this.session(base, body.byteLength, isNew, exclusive);
      try {
        for (let at = 0; at < body.byteLength; at += PART) await s.write(body.subarray(at, at + PART));
        return await s.complete();
      } catch (err) {
        await s.abort().catch(() => undefined);
        throw err;
      }
    }
    const res = await this.call(`${base}/content`, { method: "PUT", headers: { "content-type": contentType }, body: new Uint8Array(body) });
    if (!res.ok) throw await this.failed(what, res);
    return this.stored((await res.json()) as Item);
  }

  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    return this.write(this.keyUrl(key), body, contentType, "upload", true, opts.exclusive);
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    return this.write(this.itemUrl(path), body, contentType, "overwrite", false);
  }

  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    return this.session(this.keyUrl(key), opts.sizeBytes, true, opts.exclusive);
  }

  /**
   * An upload session. Its URL is itself the permission to write, and Graph
   * may refuse a request to it that carries the token, so none is sent. The
   * file appears with the last fragment.
   */
  private async session(base: string, sizeBytes: number, isNew: boolean, exclusive = false): Promise<UploadSession> {
    const res = await this.call(`${base}/createUploadSession`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": exclusive ? "fail" : "replace" } }),
    });
    if (!res.ok) throw await this.failed("start upload", res);
    const { uploadUrl } = (await res.json()) as { uploadUrl?: string };
    if (!uploadUrl?.startsWith("https://")) throw new AdapterError(this.provider, 502, "start upload returned no address");
    let sent = 0;
    let done: StoredObject | null = null;
    return {
      partBytes: PART,
      write: async (part) => {
        const to = sent + part.byteLength;
        const put = await this.fetchFn(uploadUrl, { method: "PUT", headers: { "content-range": `bytes ${sent}-${to - 1}/${sizeBytes}` }, body: new Uint8Array(part) });
        if (!put.ok) throw await this.failed("upload", put);
        if (put.status === 202) {
          const { nextExpectedRanges } = (await put.json()) as { nextExpectedRanges?: string[] };
          const next = Number(nextExpectedRanges?.[0]?.split("-")[0]);
          if (Number.isFinite(next) && next !== to) throw new AdapterError(this.provider, 502, "upload lost bytes it had taken", { code: "unavailable" });
        } else done = this.stored((await put.json()) as Item);
        sent = to;
      },
      complete: async () => {
        if (!done) throw new AdapterError(this.provider, 502, `upload is not finished (${sent} of ${sizeBytes} bytes)`, { code: "invalid" });
        return done;
      },
      abort: async () => {
        if (done) return isNew ? this.delete(done.path) : undefined;
        await (await this.fetchFn(uploadUrl, { method: "DELETE" })).body?.cancel();
      },
    };
  }

  private sessionUrl(u: OpenUpload): string {
    if (!u.ref.url?.startsWith("https://")) throw new AdapterError(this.provider, 400, "not an upload session", { code: "invalid" });
    return u.ref.url;
  }

  /** How far a session is; null when it is not there: done, dropped or too old. */
  private async sessionBytes(u: OpenUpload): Promise<number | null> {
    const res = await this.fetchFn(this.sessionUrl(u), { method: "GET" });
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("upload status", res);
    const { nextExpectedRanges } = (await res.json()) as { nextExpectedRanges?: string[] };
    const next = Number(nextExpectedRanges?.[0]?.split("-")[0]);
    return Number.isFinite(next) ? next : u.sizeBytes;
  }

  /**
   * Upload sessions, taken up again by any later call or by a browser: the
   * address is the permission to write this one file. Each fragment puts off
   * the session's end. The file appears with the last one, under its key.
   */
  readonly resumable: ResumableUploads = {
    // OneDrive's own limit on one file.
    maxBytes: 250_000_000_000,
    publishesWhole: true,
    open: async (key, opts) => {
      const res = await this.call(`${this.keyUrl(key)}/createUploadSession`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": opts.exclusive ? "fail" : "replace" } }),
      });
      if (!res.ok) throw await this.failed("start upload", res);
      const { uploadUrl } = (await res.json()) as { uploadUrl?: string };
      const u: OpenUpload = { key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: PART, ref: { url: uploadUrl ?? "" } };
      this.sessionUrl(u);
      return u;
    },
    append: async (u, offset, part) => {
      const end = offset + part.byteLength;
      const res = await this.fetchFn(this.sessionUrl(u), { method: "PUT", headers: { "content-range": `bytes ${offset}-${end - 1}/${u.sizeBytes}` }, body: new Uint8Array(part) });
      if (res.ok) {
        await res.body?.cancel();
        return u;
      }
      const err = await this.failed("upload", res);
      // 416 is its word for bytes it has; a session that is gone may have ended with them.
      if (res.status !== 416 && err.code !== "not_found") throw err;
      const held = await this.resumable.held(u);
      if (held === null || held.bytes < end) throw err;
      return u;
    },
    held: async (u) => {
      const bytes = await this.sessionBytes(u);
      if (bytes !== null) return { bytes, parts: null };
      return (await this.find(u.key))?.sizeBytes === u.sizeBytes ? { bytes: u.sizeBytes, parts: null } : null;
    },
    finish: async (u) => {
      const o = await this.find(u.key);
      if (!o) throw new AdapterError(this.provider, 400, `upload is not finished (${(await this.sessionBytes(u)) ?? 0} of ${u.sizeBytes} bytes)`, { code: "invalid" });
      return o;
    },
    cancel: async (u) => {
      const res = await this.fetchFn(this.sessionUrl(u), { method: "DELETE" });
      // While it is there, whoever has its address can still finish the file.
      if (!res.ok && res.status !== 404 && res.status !== 410) throw await this.failed("cancel upload", res);
      await res.body?.cancel();
      const o = u.exclusive ? null : await this.find(u.key);
      if (o) await this.delete(o.path);
    },
    links: async (u) => ({ kind: "session", url: this.sessionUrl(u), sendBytes: DIRECT_FRAGMENT }),
  };

  /**
   * Graph answers with a redirect to a short-lived address that needs no token.
   * It is followed by hand, so the token cannot go along to another host.
   */
  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const range: Record<string, string> = opts.range ? { range: rangeHeader(opts.range) } : {};
    let res = await this.call(`${this.itemUrl(path)}/content`, { redirect: "manual", headers: range });
    if (res.status >= 300 && res.status < 400) {
      const target = res.headers.get("location");
      await res.body?.cancel();
      if (!target?.startsWith("https://")) throw new AdapterError(this.provider, 502, "download returned no address");
      res = await this.fetchFn(target, { headers: range });
    }
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("download", res);
    return rangedResponse(res, opts.range);
  }

  async find(key: string): Promise<StoredObject | null> {
    const res = await this.call(`${this.keyUrl(key)}?${SELECT}`);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("metadata", res);
    const i = (await res.json()) as Item;
    return i.file ? this.stored(i) : null;
  }

  async head(path: string): Promise<StoredObject | null> {
    const i = await this.item(path);
    return i?.file ? this.stored(i) : null;
  }

  private async item(id: string): Promise<Item | null> {
    const res = await this.call(`${this.itemUrl(id)}?${SELECT},root`);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("metadata", res);
    return (await res.json()) as Item;
  }

  async delete(path: string): Promise<void> {
    const res = await this.call(this.itemUrl(path), { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw await this.failed("delete", res);
    await res.body?.cancel();
  }

  async move(path: string, key: string): Promise<StoredObject | null> {
    checkKey(this.provider, key);
    const at = key.lastIndexOf("/");
    const res = await this.call(`${this.itemUrl(path)}?${SELECT}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: key.slice(at + 1), parentReference: { id: await this.folder(key.slice(0, Math.max(0, at))) } }),
    });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("move", res);
    return this.stored((await res.json()) as Item);
  }

  /** The id of a folder of ours, made if need be. */
  private async folder(dir: string): Promise<string> {
    const look = async (): Promise<string | null> => {
      const res = await this.call(`${dir ? this.keyUrl(dir) : APP}?${SELECT}`);
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) throw await this.failed("folder", res);
      return ((await res.json()) as Item).id;
    };
    const there = await look();
    if (there) return there;
    const at = dir.lastIndexOf("/");
    const res = await this.call(`${this.itemUrl(await this.folder(dir.slice(0, Math.max(0, at))))}/children`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: dir.slice(at + 1), folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
    });
    if (res.ok) return ((await res.json()) as Item).id;
    // Made by someone else meanwhile.
    const now = res.status === 409 ? await look() : null;
    if (!now) throw await this.failed("create folder", res);
    return now;
  }

  /** The app folder's id; asking for it creates it. */
  private appRoot(): Promise<string> {
    return (this.appFolder ??= (async () => {
      const res = await this.call(`${APP}?$select=id`);
      if (!res.ok) throw await this.failed("app folder", res);
      return ((await res.json()) as Item).id;
    })().catch((err: unknown) => {
      this.appFolder = null;
      throw err;
    }));
  }

  /**
   * Lists folder by folder: Graph has no recursive listing that names each
   * file's folder. The cursor holds the folders still to come.
   */
  async list(opts: ListOptions = {}): Promise<ListPage> {
    const prefix = opts.prefix ?? "";
    const full = this.cfg.access === "full";
    const app = await this.appRoot();
    let state: { next: string | null; at: string; todo: Todo[] };
    if (opts.cursor) {
      try {
        state = decodeCursor(opts.cursor) as typeof state;
      } catch {
        throw new AdapterError(this.provider, 400, "invalid cursor", { code: "invalid" });
      }
    } else {
      state = { next: null, at: "", todo: full ? [{ id: "root", name: "" }] : [{ id: app, name: "" }] };
      // Straight to the folder a prefix names, when only our own files count.
      const dir = prefix.slice(0, Math.max(0, prefix.lastIndexOf("/")));
      if (dir && !full) {
        const res = await this.call(`${this.keyUrl(dir)}?$select=id`);
        if (res.status === 404) {
          await res.body?.cancel();
          return { entries: [], cursor: null };
        }
        if (!res.ok) throw await this.failed("list", res);
        state.todo = [{ id: ((await res.json()) as Item).id, name: `${dir}/` }];
      }
    }
    let url = state.next;
    if (!url) {
      const folder = state.todo.pop();
      if (!folder) return { entries: [], cursor: null };
      state.at = folder.name;
      const base = folder.id === "root" ? `${DRIVE}/root` : this.itemUrl(folder.id);
      url = `${base}/children?${SELECT}&$top=${Math.min(999, Math.max(1, opts.limit ?? 999))}`;
    }
    const res = await this.call(url);
    // A folder removed since it was seen.
    const page: Page = res.status === 404 ? { value: [] } : res.ok ? ((await res.json()) as Page) : await Promise.reject(await this.failed("list", res));
    const entries: FileEntry[] = [];
    for (const i of page.value) {
      const name = `${state.at}${i.name ?? i.id}`;
      // Our own folder's files are named from it, wherever it sits in the drive.
      if (i.folder) state.todo.push({ id: i.id, name: i.id === app ? "" : `${name}/` });
      else if (i.file && name.startsWith(prefix)) entries.push({ ...this.stored(i), name });
    }
    state.next = page["@odata.nextLink"] ?? null;
    return { entries, cursor: state.next || state.todo.length ? encodeCursor(state) : null };
  }

  /** What goes in front of the names in a folder, found by walking up to our folder or the top. */
  private async prefixOf(folderId: string | undefined, depth = 0): Promise<string> {
    if (!folderId || depth > 100) return "";
    const known = this.prefixes.get(folderId);
    if (known !== undefined) return known;
    let prefix = "";
    if (folderId !== (await this.appRoot())) {
      const f = await this.item(folderId);
      if (f && !f.root && f.parentReference?.id) prefix = `${await this.prefixOf(f.parentReference.id, depth + 1)}${f.name ?? f.id}/`;
    }
    this.prefixes.set(folderId, prefix);
    return prefix;
  }

  async changes(cursor: string | null): Promise<ChangePage> {
    const base = this.cfg.access === "full" ? `${DRIVE}/root` : APP;
    // `latest` skips what is there now.
    const res = await this.call(cursor ?? `${base}/delta?token=latest`);
    if (!res.ok) throw await this.failed("changes", res);
    const page = (await res.json()) as Page;
    const next = page["@odata.nextLink"] ?? page["@odata.deltaLink"];
    if (!next) throw new AdapterError(this.provider, 502, "changes returned no link to go on from");
    if (cursor === null) return { changed: [], removed: [], cursor: next, more: false };
    // The same item can appear more than once; the last time counts.
    const last = new Map(page.value.map((i) => [i.id, i]));
    const changed: FileEntry[] = [];
    const removed: Removed[] = [];
    for (const i of last.values()) {
      if (i.deleted) removed.push({ path: i.id });
      else if (i.file) changed.push({ ...this.stored(i), name: `${await this.prefixOf(i.parentReference?.id)}${i.name ?? i.id}` });
    }
    return { changed, removed, cursor: next, more: Boolean(page["@odata.nextLink"]) };
  }

  async quota(): Promise<Quota> {
    const res = await this.call(`${DRIVE}?$select=quota`);
    if (!res.ok) throw await this.failed("quota", res);
    const q = ((await res.json()) as { quota?: { used?: number; total?: number } }).quota;
    // A work account without a limit reports a total of 0.
    return { usedBytes: q?.used ?? null, totalBytes: q?.total ? q.total : null };
  }
}
