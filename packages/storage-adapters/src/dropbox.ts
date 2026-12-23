import { hashOf } from "./hash.js";
import { checkKey, failure, rangedResponse, rangeHeader, trimSlashes } from "./http.js";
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
import type { ResumableUploads } from "./resumable.js";

// Dropbox API v2 adapter (https://github.com/dropbox/dropbox-api-spec). A
// file's `path` here is its lower-cased Dropbox path: Dropbox ignores case, and
// its change list names what was deleted only that way.
//
// An app registered with App folder access sees its own folder as the root. One
// with Full Dropbox access sees everything: it writes under `root` and also
// lists and reads the rest.

export interface DropboxConfig {
  accessToken: string;
  /** Where new files go; empty for an App folder app, whose root is already its own. */
  root?: string;
  access?: "app" | "full";
  label?: string;
}

const API = "https://api.dropboxapi.com/2";
const CONTENT = "https://content.dropboxapi.com/2";
/** Multiples of 4 MiB, as Dropbox stores them. One request may hold 150 MiB. */
const PART = 8 * 1024 * 1024;
const ONE_REQUEST = 150 * 1024 * 1024;

export const DROPBOX_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "content_hash",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: true,
  maxPartBytes: PART,
  rateLimitHint: { requestsPerSecond: 10, concurrency: 4 },
};

interface Meta {
  ".tag"?: "file" | "folder" | "deleted";
  name: string;
  path_lower?: string;
  path_display?: string;
  size?: number;
  content_hash?: string;
  server_modified?: string;
}

/** Header-safe JSON: Dropbox takes arguments in a header, which holds ASCII only. */
export function headerJson(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Endpoint errors are 409s told apart by `error_summary`, a path of tags. */
function summaryOf(body: string): string {
  try {
    return String((JSON.parse(body) as { error_summary?: unknown }).error_summary ?? "");
  } catch {
    return "";
  }
}

function classify(status: number, body: string): AdapterErrorCode | undefined {
  const s = summaryOf(body);
  if (status === 401) return s.startsWith("missing_scope") ? "scope" : "auth";
  if (status !== 409) return undefined;
  if (/(^|\/)reset(\/|$)/.test(s)) return "cursor_expired";
  if (/insufficient_space|upload_traffic_limit_reached/.test(s)) return "quota";
  if (/too_many_write_operations|too_many_requests/.test(s)) return "throttled";
  if (/no_write_permission|access_restricted|operation_suppressed|restricted_content/.test(s)) return "scope";
  if (/not_found/.test(s)) return "not_found";
  if (/malformed_path|disallowed_name|not_file|not_folder|unsupported/.test(s)) return "invalid";
  if (/content_hash_mismatch/.test(s)) return "unavailable";
  return "conflict";
}

export class DropboxAdapter implements StorageAdapter {
  readonly provider = "dropbox";
  readonly label: string;
  readonly capabilities = DROPBOX_CAPABILITIES;
  /** "" or "/PixelRoll". */
  private readonly root: string;

  constructor(
    private readonly cfg: DropboxConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
  ) {
    this.label = cfg.label ?? "dropbox";
    const root = trimSlashes(cfg.root ?? "");
    this.root = root ? `/${root}` : "";
  }

  private async failed(what: string, res: Response): Promise<AdapterError> {
    return failure(this.provider, what, res, classify, (b) => summaryOf(b).split("/").filter((p) => /^[a-z_]+$/.test(p)).join("."));
  }

  private rpc(route: string, arg: unknown): Promise<Response> {
    return this.fetchFn(`${API}/${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.cfg.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(arg),
    });
  }

  private content(route: string, arg: unknown, body?: Uint8Array, extra: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.cfg.accessToken}`, "dropbox-api-arg": headerJson(arg), ...extra };
    if (body) headers["content-type"] = "application/octet-stream";
    return this.fetchFn(`${CONTENT}/${route}`, { method: "POST", headers, ...(body ? { body: new Uint8Array(body) } : {}) });
  }

  private pathFor(key: string): string {
    return `${this.root}/${checkKey(this.provider, key)}`;
  }

  private checkPath(path: string): string {
    if (!path.startsWith("/")) throw new AdapterError(this.provider, 400, "invalid path", { code: "invalid" });
    checkKey(this.provider, path.slice(1));
    return path;
  }

  private stored(m: Meta): StoredObject {
    const modified = Date.parse(m.server_modified ?? "");
    return {
      path: m.path_lower ?? "",
      providerChecksum: m.content_hash ?? null,
      checksumKind: "content_hash",
      sizeBytes: m.size ?? 0,
      modifiedAt: Number.isFinite(modified) ? modified : null,
    };
  }

  /** The path under the root for our files, or from the top of the Dropbox for the rest. */
  private nameOf(m: Meta): string {
    const shown = m.path_display ?? m.path_lower ?? "";
    const ours = this.root && m.path_lower?.startsWith(`${this.root.toLowerCase()}/`);
    return shown.slice(ours ? this.root.length + 1 : 1);
  }

  /** `overwrite` needs no lookup first, and `mute` keeps every photo from raising a desktop notification. */
  private commit(path: string, exclusive = false): Record<string, unknown> {
    return { path, mode: exclusive ? "add" : "overwrite", autorename: false, mute: true };
  }

  private async write(path: string, body: Uint8Array, what: string, exclusive = false): Promise<StoredObject> {
    if (body.byteLength > ONE_REQUEST) {
      const s = this.session(path, exclusive);
      for (let at = 0; at < body.byteLength; at += PART) await s.write(body.subarray(at, at + PART));
      return s.complete();
    }
    // Dropbox refuses the upload when what arrived does not match the hash.
    const res = await this.content("files/upload", { ...this.commit(path, exclusive), content_hash: hashOf("content_hash", body) }, body);
    if (!res.ok) throw await this.failed(what, res);
    return this.stored((await res.json()) as Meta);
  }

  async put(key: string, body: Uint8Array, _contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    return this.write(this.pathFor(key), body, "upload", opts.exclusive);
  }

  async overwrite(path: string, body: Uint8Array, _contentType: string): Promise<StoredObject> {
    return this.write(this.checkPath(path), body, "overwrite");
  }

  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    return this.session(this.pathFor(key), opts.exclusive);
  }

  private session(path: string, exclusive = false): UploadSession {
    let id: string | null = null;
    let offset = 0;
    return {
      partBytes: PART,
      write: async (part) => {
        const content_hash = hashOf("content_hash", part);
        const res =
          id === null
            ? await this.content("files/upload_session/start", { close: false, content_hash }, part)
            : await this.content("files/upload_session/append_v2", { cursor: { session_id: id, offset }, close: false, content_hash }, part);
        if (!res.ok) throw await this.failed("upload", res);
        if (id === null) id = ((await res.json()) as { session_id: string }).session_id;
        else await res.body?.cancel();
        offset += part.byteLength;
      },
      complete: async () => {
        if (id === null) throw new AdapterError(this.provider, 400, "nothing was uploaded", { code: "invalid" });
        const res = await this.content("files/upload_session/finish", { cursor: { session_id: id, offset }, commit: this.commit(path, exclusive) }, new Uint8Array());
        if (!res.ok) throw await this.failed("finish upload", res);
        return this.stored((await res.json()) as Meta);
      },
      // Dropbox has no call for this: an unfinished session shows nowhere and expires after 7 days.
      abort: async () => undefined,
    };
  }

  /** Where a session is, from its refusal of an offset that cannot be right; null when it is gone. */
  private async sessionOffset(id: string, wrong: number): Promise<number | null> {
    const res = await this.content("files/upload_session/append_v2", { cursor: { session_id: id, offset: wrong }, close: false }, new Uint8Array());
    // Nothing was added, so an offset that was right after all is still where it is.
    if (res.ok) {
      await res.body?.cancel();
      return wrong;
    }
    const body = await res.clone().text();
    const correct = /"correct_offset"\s*:\s*(\d+)/.exec(body);
    if (correct) {
      await res.body?.cancel();
      return Number(correct[1]);
    }
    const err = await this.failed("upload status", res);
    if (err.code === "not_found") return null;
    throw err;
  }

  /**
   * An upload session, for a week, taken up again by its id and how far it is.
   * Dropbox has no way to ask for that; it says so when it is told a wrong one.
   * Every request needs our token, so a client cannot send bytes by itself:
   * the one address Dropbox gives out takes 150 MB at most.
   */
  readonly resumable: ResumableUploads = {
    maxBytes: 2_199_019_061_248,
    open: async (key, opts) => {
      this.pathFor(key);
      const res = await this.content("files/upload_session/start", { close: false }, new Uint8Array());
      if (!res.ok) throw await this.failed("start upload", res);
      const { session_id } = (await res.json()) as { session_id: string };
      return { key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: PART, ref: { session: session_id } };
    },
    append: async (u, offset, part) => {
      const res = await this.content("files/upload_session/append_v2", { cursor: { session_id: u.ref.session, offset }, close: false, content_hash: hashOf("content_hash", part) }, part);
      if (res.ok) {
        await res.body?.cancel();
        return u;
      }
      const correct = Number(/"correct_offset"\s*:\s*(\d+)/.exec(await res.clone().text())?.[1] ?? -1);
      const err = await this.failed("upload", res);
      // It has these bytes from a try whose answer was lost.
      if (correct >= offset + part.byteLength) return u;
      throw err;
    },
    held: async (u) => {
      // One past the end is never right.
      const at = await this.sessionOffset(u.ref.session!, u.sizeBytes + 1);
      if (at !== null) return { bytes: Math.min(at, u.sizeBytes), parts: null };
      return (await this.find(u.key))?.sizeBytes === u.sizeBytes ? { bytes: u.sizeBytes, parts: null } : null;
    },
    finish: async (u) => {
      const res = await this.content("files/upload_session/finish", { cursor: { session_id: u.ref.session, offset: u.sizeBytes }, commit: this.commit(this.pathFor(u.key), u.exclusive) }, new Uint8Array());
      if (res.ok) return this.stored((await res.json()) as Meta);
      const err = await this.failed("finish upload", res);
      // Finished before, and the answer was lost.
      const done = err.code === "not_found" ? await this.find(u.key) : null;
      if (done) return done;
      if (u.exclusive && err.code === "conflict") throw err;
      throw err.code === "not_found" || err.code === "conflict" ? new AdapterError(this.provider, 400, "upload is not finished", { code: "invalid" }) : err;
    },
    // Dropbox has no call for dropping a session: it shows nowhere, and ends after a week.
    cancel: async (u) => {
      const done = u.exclusive ? null : await this.find(u.key);
      if (done) await this.delete(done.path);
    },
  };

  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const res = await this.content("files/download", { path: this.checkPath(path) }, undefined, opts.range ? { range: rangeHeader(opts.range) } : {});
    if (!res.ok) {
      const err = await this.failed("download", res);
      if (err.code === "not_found") return null;
      throw err;
    }
    return rangedResponse(res, opts.range);
  }

  async find(key: string): Promise<StoredObject | null> {
    return this.head(this.pathFor(key));
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.rpc("files/get_metadata", { path: this.checkPath(path) });
    if (!res.ok) {
      const err = await this.failed("metadata", res);
      if (err.code === "not_found") return null;
      throw err;
    }
    const m = (await res.json()) as Meta;
    return m[".tag"] === "file" ? this.stored(m) : null;
  }

  async delete(path: string): Promise<void> {
    const res = await this.rpc("files/delete_v2", { path: this.checkPath(path) });
    if (res.ok) return void (await res.body?.cancel());
    const err = await this.failed("delete", res);
    if (err.code !== "not_found") throw err;
  }

  async move(path: string, key: string): Promise<StoredObject | null> {
    const target = this.pathFor(key);
    if (target.toLowerCase() === path.toLowerCase()) return this.head(path);
    const res = await this.rpc("files/move_v2", { from_path: this.checkPath(path), to_path: target, autorename: false });
    if (res.status === 409 && summaryOf(await res.clone().text()).startsWith("from_lookup/not_found")) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await this.failed("move", res);
    return this.stored(((await res.json()) as { metadata: Meta }).metadata);
  }

  /** Where listings start: all of it with full access, else our folder. */
  private get top(): string {
    return this.cfg.access === "full" ? "" : this.root;
  }

  private async entries(res: Response): Promise<{ entries: Meta[]; cursor: string; has_more: boolean }> {
    return (await res.json()) as { entries: Meta[]; cursor: string; has_more: boolean };
  }

  async list(opts: ListOptions = {}): Promise<ListPage> {
    const prefix = opts.prefix ?? "";
    // Our own files are named from our folder, so a prefix can start the walk
    // there; with full access it may as well be a folder of the person's own.
    const folder = prefix.includes("/") && this.cfg.access !== "full" ? `/${prefix.slice(0, prefix.lastIndexOf("/"))}` : "";
    const res = opts.cursor
      ? await this.rpc("files/list_folder/continue", { cursor: opts.cursor })
      : await this.rpc("files/list_folder", { path: `${this.top}${folder}`, recursive: true, limit: Math.min(2000, Math.max(1, opts.limit ?? 2000)) });
    if (!res.ok) {
      const err = await this.failed("list", res);
      // A folder nobody has written to yet.
      if (err.code === "not_found" && !opts.cursor) return { entries: [], cursor: null };
      throw err;
    }
    const page = await this.entries(res);
    const want = prefix.toLowerCase();
    const entries: FileEntry[] = page.entries
      .filter((m) => m[".tag"] === "file")
      .map((m) => ({ ...this.stored(m), name: this.nameOf(m) }))
      .filter((e) => e.name.toLowerCase().startsWith(want));
    return { entries, cursor: page.has_more ? page.cursor : null };
  }

  async changes(cursor: string | null): Promise<ChangePage> {
    if (cursor === null) {
      let res = await this.rpc("files/list_folder/get_latest_cursor", { path: this.top, recursive: true });
      if (!res.ok) {
        const err = await this.failed("start of changes", res);
        if (err.code !== "not_found") throw err;
        // Our folder is made by the first upload; a cursor needs it now.
        const made = await this.rpc("files/create_folder_v2", { path: this.top });
        if (!made.ok) throw await this.failed("create folder", made);
        await made.body?.cancel();
        res = await this.rpc("files/list_folder/get_latest_cursor", { path: this.top, recursive: true });
        if (!res.ok) throw await this.failed("start of changes", res);
      }
      return { changed: [], removed: [], cursor: ((await res.json()) as { cursor: string }).cursor, more: false };
    }
    const res = await this.rpc("files/list_folder/continue", { cursor });
    if (!res.ok) throw await this.failed("changes", res);
    const page = await this.entries(res);
    // Entries come in order, and a later one can bring back what an earlier one removed.
    const changed = new Map<string, FileEntry>();
    const removed = new Map<string, Removed>();
    for (const m of page.entries) {
      const path = m.path_lower;
      if (!path) continue;
      if (m[".tag"] === "deleted") {
        // It does not say whether a file or a folder went, so both go.
        for (const p of [...changed.keys()]) if (p === path || p.startsWith(`${path}/`)) changed.delete(p);
        removed.set(path, { path });
        removed.set(`${path}/`, { pathPrefix: `${path}/` });
      } else if (m[".tag"] === "file") {
        changed.set(path, { ...this.stored(m), name: this.nameOf(m) });
        removed.delete(path);
      }
    }
    return { changed: [...changed.values()], removed: [...removed.values()], cursor: page.cursor, more: page.has_more };
  }

  async quota(): Promise<Quota> {
    const res = await this.rpc("users/get_space_usage", null);
    if (!res.ok) throw await this.failed("quota", res);
    const u = (await res.json()) as {
      used: number;
      allocation?: { ".tag"?: string; allocated?: number; used?: number; user_within_team_space_allocated?: number };
    };
    const a = u.allocation;
    // A team shares its space unless this member has a limit of their own.
    if (a?.[".tag"] === "team" && !a.user_within_team_space_allocated) return { usedBytes: a.used ?? u.used, totalBytes: a.allocated ?? null };
    return { usedBytes: u.used, totalBytes: (a?.[".tag"] === "team" ? a.user_within_team_space_allocated : a?.allocated) ?? null };
  }
}
