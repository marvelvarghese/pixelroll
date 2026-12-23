import { checkKey, failure, rangedResponse, rangeHeader } from "./http.js";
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
  type StorageAdapter,
  type StoredObject,
  type UploadOptions,
  type UploadSession,
} from "./types.js";
import type { OpenUpload, ResumableUploads } from "./resumable.js";

// Google Drive v3 adapter. Files live under the connection's folder; the
// adapter addresses them by Drive file id (Drive has no paths), and the
// replica row stores that id as its `path`. The key a file was written under
// is kept in its `appProperties`, which is its `name` here.
//
// Two kinds of access (risk PXH-A). `app` (the drive.file scope) sees the files
// PixelRoll created and nothing else. `full` (drive.readonly beside drive.file)
// also lists and reads everything else in My Drive, under its folder path, and
// still writes only its own files.

export interface DriveConfig {
  /** Short-lived access token, minted per call by integrations custody. */
  accessToken?: string;
  /** Or a refresh grant the adapter exchanges once per instance. */
  refresh?: { clientId: string; clientSecret: string; refreshToken: string };
  /** Drive folder id the connection's root_path resolves to. */
  folderId: string;
  access?: "app" | "full";
  label?: string;
}

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const TOKEN = "https://oauth2.googleapis.com/token";
const FILE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
const FIELDS = "id,name,mimeType,md5Checksum,sha1Checksum,size,modifiedTime,trashed,appProperties,parents";
const FOLDER = "application/vnd.google-apps.folder";
/** Google's own documents, folders and shortcuts hold no bytes to copy. */
const isNative = (mime: string | undefined) => Boolean(mime?.startsWith("application/vnd.google-apps."));
/** Drive takes a file with its metadata in one request up to 5 MB; above it, a resumable session. */
const ONE_REQUEST = 5 * 1000 * 1000;
/** Chunks are multiples of 256 KiB. */
const CHUNK = 8 * 1024 * 1024;
/** What a browser sends at a time; Drive names no upper limit. */
const DIRECT_CHUNK = 4 * CHUNK;

export const DRIVE_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "md5",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: true,
  maxPartBytes: CHUNK,
  rateLimitHint: { requestsPerSecond: 10, concurrency: 4 },
};

interface DriveFile {
  id: string;
  name?: string;
  md5Checksum?: string;
  sha1Checksum?: string;
  size?: string;
  modifiedTime?: string;
  trashed?: boolean;
  mimeType?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
}

// A Drive property holds at most 124 bytes of UTF-8, its key included, so a
// long key is split over pixelrollKey, pixelrollKey1, … (an app may set 30).
const KEY_CHUNK = 96;

export function keyProperties(key: string): Record<string, string> {
  const enc = new TextEncoder();
  const out: Record<string, string> = {};
  let chunk = "";
  let n = 0;
  const flush = () => {
    out[`pixelrollKey${n || ""}`] = chunk;
    n++;
    chunk = "";
  };
  for (const c of key) {
    if (enc.encode(chunk + c).byteLength > KEY_CHUNK) flush();
    chunk += c;
  }
  flush();
  return out;
}

function keyOf(f: DriveFile): string | null {
  const p = f.appProperties;
  if (!p?.pixelrollKey) return null;
  let key = p.pixelrollKey;
  for (let i = 1; p[`pixelrollKey${i}`] !== undefined; i++) key += p[`pixelrollKey${i}`]!;
  return key;
}

/** Drive answers 403 for rate limits and for a full Drive; the reason tells them apart. */
function classify(_status: number, body: string): AdapterErrorCode | undefined {
  if (/"(?:userRateLimitExceeded|rateLimitExceeded|sharingRateLimitExceeded)"/.test(body)) return "throttled";
  if (/"storageQuotaExceeded"/.test(body)) return "quota";
  return undefined;
}

function toStored(f: DriveFile, sizeFallback = 0): StoredObject {
  const modified = Date.parse(f.modifiedTime ?? "");
  return {
    path: f.id,
    providerChecksum: f.md5Checksum ?? null,
    checksumKind: "md5",
    ...(f.sha1Checksum ? { sha1: f.sha1Checksum } : {}),
    sizeBytes: Number(f.size ?? sizeFallback),
    modifiedAt: Number.isFinite(modified) ? modified : null,
  };
}

/** How far a session is, from the Range of a 308; no Range means nothing has arrived. */
function heldBytes(res: Response): number {
  const m = /^bytes=0-(\d+)$/.exec(res.headers.get("range") ?? "");
  return m ? Number(m[1]) + 1 : 0;
}

export class DriveAdapter implements StorageAdapter {
  readonly provider = "google-drive";
  readonly label: string;
  readonly capabilities = DRIVE_CAPABILITIES;
  private token: string | undefined;
  private folders: Map<string, { name: string; parent: string | null }> | null = null;

  constructor(
    private readonly cfg: DriveConfig,
    private readonly fetchFn: FetchFn = defaultFetch,
  ) {
    this.label = cfg.label ?? `drive:${cfg.folderId}`;
    this.token = cfg.accessToken;
  }

  private async accessToken(): Promise<string> {
    if (this.token) return this.token;
    const r = this.cfg.refresh;
    if (!r) throw new AdapterError(this.provider, 401, "no access token or refresh grant");
    const res = await this.fetchFn(TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: r.clientId,
        client_secret: r.clientSecret,
        refresh_token: r.refreshToken,
      }).toString(),
    });
    if (!res.ok) throw new AdapterError(this.provider, res.status, "token refresh failed", { code: "auth" });
    const body = (await res.json()) as { access_token?: string };
    if (!body.access_token) throw new AdapterError(this.provider, 502, "token refresh returned no token");
    this.token = body.access_token;
    return this.token;
  }

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${await this.accessToken()}`);
    return this.fetchFn(url, { ...init, headers });
  }

  private checkId(path: string): string {
    if (!FILE_ID_RE.test(path)) throw new AdapterError(this.provider, 400, "invalid Drive file id");
    return path;
  }

  /** Names are not unique in Drive, so nothing is ever written over by one. */
  async put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    checkKey(this.provider, key);
    if (body.byteLength > ONE_REQUEST) {
      const session = await this.startUpload(key, { sizeBytes: body.byteLength, contentType });
      return this.sendAll(session, body);
    }
    const boundary = `pixelroll${crypto.randomUUID().replace(/-/g, "")}`;
    const meta = JSON.stringify({ name: key.split("/").pop(), parents: [this.cfg.folderId], appProperties: keyProperties(key) });
    const enc = new TextEncoder();
    const head = enc.encode(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${contentType}\r\n\r\n`,
    );
    const tail = enc.encode(`\r\n--${boundary}--`);
    const payload = new Uint8Array(head.byteLength + body.byteLength + tail.byteLength);
    payload.set(head, 0);
    payload.set(body, head.byteLength);
    payload.set(tail, head.byteLength + body.byteLength);
    const res = await this.call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
      method: "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body: payload,
    });
    if (!res.ok) throw await failure(this.provider, "upload", res, classify);
    return toStored((await res.json()) as DriveFile, body.byteLength);
  }

  private async sendAll(session: UploadSession, body: Uint8Array): Promise<StoredObject> {
    try {
      for (let at = 0; at < body.byteLength; at += session.partBytes) await session.write(body.subarray(at, at + session.partBytes));
      return await session.complete();
    } catch (err) {
      await session.abort().catch(() => undefined);
      throw err;
    }
  }

  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    checkKey(this.provider, key);
    return this.session(`${UPLOAD}/files`, "POST", { name: key.split("/").pop(), parents: [this.cfg.folderId], appProperties: keyProperties(key) }, opts);
  }

  /**
   * A resumable upload. The session URI is itself the permission to write, so
   * it is neither logged nor returned. Drive publishes the file with the last
   * chunk; until then nothing shows.
   */
  private async session(url: string, method: "POST" | "PATCH", metadata: object, opts: UploadOptions): Promise<UploadSession> {
    const started = await this.call(`${url}?uploadType=resumable&fields=${FIELDS}`, {
      method,
      headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": opts.contentType, "x-upload-content-length": String(opts.sizeBytes) },
      body: JSON.stringify(metadata),
    });
    if (!started.ok) throw await failure(this.provider, "start upload", started, classify);
    const target = started.headers.get("location");
    await started.body?.cancel();
    if (!target?.startsWith("https://www.googleapis.com/")) throw new AdapterError(this.provider, 502, "start upload returned no session");
    let sent = 0;
    let done: StoredObject | null = null;

    const send = async (part: Uint8Array): Promise<void> => {
      let at = 0;
      // A chunk may be taken in part: Range says how far, and the rest is sent again.
      for (let tries = 0; at < part.byteLength; tries++) {
        const rest = part.subarray(at);
        const from = sent + at;
        const res = await this.fetchFn(target, {
          method: "PUT",
          headers: { "content-range": `bytes ${from}-${from + rest.byteLength - 1}/${opts.sizeBytes}` },
          body: new Uint8Array(rest),
          redirect: "manual",
        });
        if (res.ok) {
          done = toStored((await res.json()) as DriveFile, opts.sizeBytes);
          at = part.byteLength;
          break;
        }
        if (res.status !== 308) throw await failure(this.provider, "upload", res, classify);
        await res.body?.cancel();
        const got = /^bytes=0-(\d+)$/.exec(res.headers.get("range") ?? "");
        const next = (got ? Number(got[1]) + 1 : 0) - sent;
        if (next < at || next > part.byteLength || (next === at && tries >= 3)) throw new AdapterError(this.provider, 502, "upload lost bytes it had taken", { code: "unavailable" });
        at = next;
      }
      sent += part.byteLength;
    };
    return {
      partBytes: CHUNK,
      write: send,
      complete: async () => {
        if (!done) throw new AdapterError(this.provider, 502, `upload is not finished (${sent} of ${opts.sizeBytes} bytes)`, { code: "invalid" });
        return done;
      },
      abort: async () => {
        // The file is already there when only what came after the last chunk failed.
        if (done && method === "POST") return this.delete(done.path);
        // Drive answers a cancelled session with 499.
        const res = await this.fetchFn(target, { method: "DELETE" });
        await res.body?.cancel();
      },
    };
  }

  /** The file, when the session is done; how far it is; or null when Drive no longer knows it. */
  private async sessionState(u: OpenUpload): Promise<StoredObject | number | null> {
    const res = await this.fetchFn(this.sessionUrl(u), { method: "PUT", headers: { "content-range": `bytes */${u.sizeBytes}` }, redirect: "manual" });
    if (res.ok) return toStored((await res.json()) as DriveFile, u.sizeBytes);
    if (res.status === 308) {
      await res.body?.cancel();
      return heldBytes(res);
    }
    const err = await failure(this.provider, "upload status", res, classify);
    if (err.code !== "not_found" && res.status !== 499) throw err;
    // A session is forgotten some time after it is done, too.
    return this.find(u.key);
  }

  private sessionUrl(u: OpenUpload): string {
    if (!u.ref.url?.startsWith("https://www.googleapis.com/")) throw new AdapterError(this.provider, 400, "not a Drive upload session", { code: "invalid" });
    return u.ref.url;
  }

  /**
   * A resumable session lives for a week, and its address is itself the
   * permission to write, so a browser can send the bytes. Drive documents the
   * address without saying so; Cloud Storage, whose protocol it is, does. A
   * browser is let in only from the origin that was named when it was opened.
   */
  readonly resumable: ResumableUploads = {
    // Drive's own limit on one file is 5 TB.
    maxBytes: 5_000_000_000_000,
    publishesWhole: true,
    open: async (key, opts) => {
      checkKey(this.provider, key);
      const started = await this.call(`${UPLOAD}/files?uploadType=resumable&fields=${FIELDS}`, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": opts.contentType,
          "x-upload-content-length": String(opts.sizeBytes),
          ...(opts.origin ? { origin: opts.origin } : {}),
        },
        body: JSON.stringify({ name: key.split("/").pop(), parents: [this.cfg.folderId], appProperties: keyProperties(key) }),
      });
      if (!started.ok) throw await failure(this.provider, "start upload", started, classify);
      await started.body?.cancel();
      const u: OpenUpload = { key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: CHUNK, ref: { url: started.headers.get("location") ?? "" } };
      this.sessionUrl(u);
      return u;
    },
    append: async (u, offset, part) => {
      const end = offset + part.byteLength;
      // Drive may take a part of what it was sent, and says how far it got.
      for (let at = offset, tries = 0; at < end; tries++) {
        const res = await this.fetchFn(this.sessionUrl(u), {
          method: "PUT",
          headers: { "content-range": `bytes ${at}-${end - 1}/${u.sizeBytes}` },
          body: new Uint8Array(part.subarray(at - offset)),
          redirect: "manual",
        });
        let next: number;
        if (res.ok) {
          await res.body?.cancel();
          next = end;
        } else if (res.status === 308) {
          await res.body?.cancel();
          next = heldBytes(res);
        } else {
          const err = await failure(this.provider, "upload", res, classify);
          // It may have these bytes from a try whose answer was lost.
          const state = err.code === "throttled" || err.code === "auth" || err.code === "quota" ? null : await this.sessionState(u);
          if (state === null || (typeof state === "number" && state < end)) throw err;
          next = end;
        }
        if (next < at || (next === at && tries >= 3)) throw new AdapterError(this.provider, 502, "upload lost bytes it had taken", { code: "unavailable" });
        at = next;
      }
      return u;
    },
    held: async (u) => {
      const s = await this.sessionState(u);
      if (s === null) return null;
      return { bytes: typeof s === "number" ? s : u.sizeBytes, parts: null };
    },
    finish: async (u) => {
      const s = await this.sessionState(u);
      if (s === null || typeof s === "number") throw new AdapterError(this.provider, 400, `upload is not finished (${s ?? 0} of ${u.sizeBytes} bytes)`, { code: "invalid" });
      // Drive works out a file's SHA-1 on its own time; the metadata has it when it is ready.
      return s.sha1 ? s : ((await this.head(s.path)) ?? s);
    },
    cancel: async (u) => {
      // Asked again after: a client that has the address may finish the file in between.
      for (let tries = 0; tries < 3; tries++) {
        const s = await this.sessionState(u);
        if (s === null) return;
        if (typeof s !== "number") return u.exclusive ? undefined : this.delete(s.path);
        const res = await this.fetchFn(this.sessionUrl(u), { method: "DELETE" });
        // Drive answers a cancelled session with 499.
        if (!res.ok && ![404, 410, 499].includes(res.status)) throw await failure(this.provider, "cancel upload", res, classify);
        await res.body?.cancel();
      }
      throw new AdapterError(this.provider, 502, "the upload could not be cancelled", { code: "unavailable" });
    },
    links: async (u) => ({ kind: "session", url: this.sessionUrl(u), sendBytes: DIRECT_CHUNK }),
  };

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    if (body.byteLength > ONE_REQUEST) return this.sendAll(await this.session(`${UPLOAD}/files/${this.checkId(path)}`, "PATCH", {}, { sizeBytes: body.byteLength, contentType }), body);
    const res = await this.call(`${UPLOAD}/files/${this.checkId(path)}?uploadType=media&fields=${FIELDS}`, {
      method: "PATCH",
      headers: { "content-type": contentType },
      body: new Uint8Array(body),
    });
    if (!res.ok) throw await failure(this.provider, "overwrite", res, classify);
    return toStored((await res.json()) as DriveFile, body.byteLength);
  }

  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    const res = await this.call(`${API}/files/${this.checkId(path)}?alt=media`, opts.range ? { headers: { range: rangeHeader(opts.range) } } : {});
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await failure(this.provider, "download", res, classify);
    return rangedResponse(res, opts.range);
  }

  async find(key: string): Promise<StoredObject | null> {
    const text = (s: string) => `'${s.replace(/['\\]/g, "\\$&")}'`;
    const has = Object.entries(keyProperties(checkKey(this.provider, key))).map(([k, v]) => `appProperties has { key=${text(k)} and value=${text(v)} }`);
    const q = new URLSearchParams({ q: [`${text(this.cfg.folderId)} in parents`, "trashed = false", ...has].join(" and "), fields: `files(${FIELDS})`, spaces: "drive" });
    const res = await this.call(`${API}/files?${q.toString()}`);
    if (!res.ok) throw await failure(this.provider, "find", res, classify);
    // A longer key starts with the same properties.
    const f = ((await res.json()) as { files?: DriveFile[] }).files?.find((x) => keyOf(x) === key);
    return f ? toStored(f) : null;
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.call(`${API}/files/${this.checkId(path)}?fields=${FIELDS}`);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await failure(this.provider, "metadata", res, classify);
    const f = (await res.json()) as DriveFile;
    return f.trashed ? null : toStored(f);
  }

  async delete(path: string): Promise<void> {
    const res = await this.call(`${API}/files/${this.checkId(path)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw await failure(this.provider, "delete", res, classify);
    await res.body?.cancel();
  }

  /** Out of the connection's folder, where every file is flat, into one of its own named for the key's. */
  async move(path: string, key: string): Promise<StoredObject | null> {
    checkKey(this.provider, key);
    const found = await this.call(`${API}/files/${this.checkId(path)}?fields=${FIELDS}`);
    if (found.status === 404) {
      await found.body?.cancel();
      return null;
    }
    if (!found.ok) throw await failure(this.provider, "metadata", found, classify);
    const f = (await found.json()) as DriveFile;
    if (f.trashed) return null;
    const folder = await this.subfolder(key.slice(0, Math.max(0, key.lastIndexOf("/"))));
    // Properties of a longer old key would stay unless they are taken away.
    const old = Object.fromEntries(Object.keys(f.appProperties ?? {}).filter((k) => k.startsWith("pixelrollKey")).map((k) => [k, null]));
    const leave = (f.parents ?? []).filter((p) => p !== folder);
    const q = new URLSearchParams({ fields: FIELDS, ...(f.parents?.includes(folder) ? {} : { addParents: folder }), ...(leave.length ? { removeParents: leave.join(",") } : {}) });
    const res = await this.call(`${API}/files/${path}?${q.toString()}`, { method: "PATCH", headers: { "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name: key.split("/").pop(), appProperties: { ...old, ...keyProperties(key) } }) });
    if (!res.ok) throw await failure(this.provider, "move", res, classify);
    return toStored((await res.json()) as DriveFile);
  }

  /** A folder inside the connection's, found by the property it was made with. Two made at once are both good. */
  private async subfolder(dir: string): Promise<string> {
    if (!dir) return this.cfg.folderId;
    const props = { pixelrollFolder: dir };
    const text = dir.replace(/['\\]/g, "\\$&");
    const q = new URLSearchParams({ q: `'${this.cfg.folderId}' in parents and trashed = false and mimeType = '${FOLDER}' and appProperties has { key='pixelrollFolder' and value='${text}' }`, fields: "files(id)", spaces: "drive" });
    const res = await this.call(`${API}/files?${q.toString()}`);
    if (!res.ok) throw await failure(this.provider, "find folder", res, classify);
    const there = ((await res.json()) as { files?: DriveFile[] }).files?.[0];
    if (there) return there.id;
    const made = await this.call(`${API}/files?fields=id`, { method: "POST", headers: { "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name: dir.split("/").pop(), mimeType: FOLDER, parents: [this.cfg.folderId], appProperties: props }) });
    if (!made.ok) throw await failure(this.provider, "create folder", made, classify);
    return ((await made.json()) as DriveFile).id;
  }

  /** Every folder in My Drive, once per adapter: names are built from it. */
  private async folderMap(): Promise<NonNullable<DriveAdapter["folders"]>> {
    if (this.folders) return this.folders;
    const map: NonNullable<DriveAdapter["folders"]> = new Map();
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({ q: `mimeType = '${FOLDER}' and 'me' in owners`, pageSize: "1000", fields: "nextPageToken,files(id,name,parents)", spaces: "drive" });
      if (pageToken) q.set("pageToken", pageToken);
      const res = await this.call(`${API}/files?${q.toString()}`);
      if (!res.ok) throw await failure(this.provider, "list folders", res, classify);
      const page = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string };
      for (const f of page.files ?? []) map.set(f.id, { name: f.name ?? f.id, parent: f.parents?.[0] ?? null });
      pageToken = page.nextPageToken;
    } while (pageToken);
    return (this.folders = map);
  }

  /** The key we wrote it under, or its folder path in My Drive. A `/` in a Drive name is not a folder. */
  private async nameOf(f: DriveFile): Promise<string> {
    const key = keyOf(f);
    if (key) return key;
    const parts = [f.name ?? f.id];
    if (this.cfg.access === "full") {
      const folders = await this.folderMap();
      let at = f.parents?.[0] ?? null;
      // The root folder is not in the map, which ends the walk; the bound is for a cycle.
      for (let depth = 0; at && depth < 100; depth++) {
        const folder = folders.get(at);
        if (!folder) break;
        parts.unshift(folder.name);
        at = folder.parent;
      }
    }
    return parts.map((p) => p.replace(/\//g, "_") || "_").join("/");
  }

  /** Is this one of the connection's files: in its folder, or anywhere with full access. */
  private covers(f: DriveFile): boolean {
    return !f.trashed && !isNative(f.mimeType) && (this.cfg.access === "full" || (f.parents ?? []).includes(this.cfg.folderId));
  }

  /** Drive cannot search a property by prefix, so `prefix` is filtered here and a page can come back short. */
  async list(opts: ListOptions = {}): Promise<ListPage> {
    const scope = this.cfg.access === "full" ? "'me' in owners" : `'${this.cfg.folderId.replace(/['\\]/g, "\\$&")}' in parents`;
    const q = new URLSearchParams({
      q: `${scope} and trashed = false and mimeType != '${FOLDER}'`,
      pageSize: String(Math.min(1000, Math.max(1, opts.limit ?? 1000))),
      fields: `nextPageToken,files(${FIELDS})`,
      spaces: "drive",
    });
    if (opts.cursor) q.set("pageToken", opts.cursor);
    const res = await this.call(`${API}/files?${q.toString()}`);
    if (!res.ok) throw await failure(this.provider, "list", res, classify);
    const page = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string };
    const entries: FileEntry[] = [];
    for (const f of page.files ?? []) {
      if (!this.covers(f)) continue;
      const name = await this.nameOf(f);
      if (name.startsWith(opts.prefix ?? "")) entries.push({ ...toStored(f), name });
    }
    return { entries, cursor: page.nextPageToken ?? null };
  }

  /** The account's change list, kept to this connection's files. */
  async changes(cursor: string | null): Promise<ChangePage> {
    if (cursor === null) {
      const res = await this.call(`${API}/changes/startPageToken`);
      if (!res.ok) throw await failure(this.provider, "start of changes", res, classify);
      return { changed: [], removed: [], cursor: ((await res.json()) as { startPageToken: string }).startPageToken, more: false };
    }
    const q = new URLSearchParams({
      pageToken: cursor,
      pageSize: "1000",
      includeRemoved: "true",
      restrictToMyDrive: "false",
      spaces: "drive",
      fields: `nextPageToken,newStartPageToken,changes(changeType,removed,fileId,file(${FIELDS}))`,
    });
    const res = await this.call(`${API}/changes?${q.toString()}`);
    if (!res.ok) throw await failure(this.provider, "changes", res, classify);
    const page = (await res.json()) as { nextPageToken?: string; newStartPageToken?: string; changes?: { changeType?: string; removed?: boolean; fileId?: string; file?: DriveFile }[] };
    const out: ChangePage = { changed: [], removed: [], cursor: page.nextPageToken ?? page.newStartPageToken ?? cursor, more: Boolean(page.nextPageToken) };
    for (const c of page.changes ?? []) {
      if (!c.fileId || (c.changeType && c.changeType !== "file")) continue;
      // A file that left the folder or went to the trash is gone for this connection.
      if (c.removed || !c.file || !this.covers(c.file)) out.removed.push({ path: c.fileId });
      else out.changed.push({ ...toStored(c.file), name: await this.nameOf(c.file) });
    }
    return out;
  }

  async quota(): Promise<Quota> {
    const res = await this.call(`${API}/about?fields=storageQuota(limit,usage)`);
    if (!res.ok) throw await failure(this.provider, "quota", res, classify);
    const q = ((await res.json()) as { storageQuota?: { limit?: string; usage?: string } }).storageQuota;
    return { usedBytes: q?.usage === undefined ? null : Number(q.usage), totalBytes: q?.limit === undefined ? null : Number(q.limit) };
  }
}

/** Creates a folder in the user's Drive (in the root) and returns its id. */
export async function createDriveFolder(accessToken: string, name: string, fetchFn: FetchFn = defaultFetch): Promise<string> {
  const res = await fetchFn(`${API}/files?fields=id`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER }),
  });
  if (!res.ok) throw await failure("google-drive", "folder create", res, classify);
  return ((await res.json()) as { id: string }).id;
}
