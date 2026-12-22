import { checkKey, failure, rangedResponse, rangeHeader } from "./http.js";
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
} from "./types.js";

// Google Drive v3 adapter. Files live under the connection's folder; the
// adapter addresses them by Drive file id (Drive has no paths), and the
// replica row stores that id as its `path`. The key a file was written under
// is kept in its `appProperties`, which is its `name` here.

export interface DriveConfig {
  /** Short-lived access token, minted per call by integrations custody. */
  accessToken?: string;
  /** Or a refresh grant the adapter exchanges once per instance. */
  refresh?: { clientId: string; clientSecret: string; refreshToken: string };
  /** Drive folder id the connection's root_path resolves to. */
  folderId: string;
  label?: string;
}

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const TOKEN = "https://oauth2.googleapis.com/token";
const FILE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;
const FIELDS = "id,name,md5Checksum,size,modifiedTime,trashed,appProperties";

export const DRIVE_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "md5",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: false,
  delta: false,
  maxPartBytes: null,
  rateLimitHint: { requestsPerSecond: 10, concurrency: 4 },
};

interface DriveFile {
  id: string;
  name?: string;
  md5Checksum?: string;
  size?: string;
  modifiedTime?: string;
  trashed?: boolean;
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
    sizeBytes: Number(f.size ?? sizeFallback),
    modifiedAt: Number.isFinite(modified) ? modified : null,
  };
}

export class DriveAdapter implements StorageAdapter {
  readonly provider = "google-drive";
  readonly label: string;
  readonly capabilities = DRIVE_CAPABILITIES;
  private token: string | undefined;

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

  async put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    checkKey(this.provider, key);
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

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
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

  /** The files in the connection's folder. Drive cannot search by prefix on a property, so it is filtered here. */
  async list(opts: ListOptions = {}): Promise<ListPage> {
    const q = new URLSearchParams({
      q: `'${this.cfg.folderId.replace(/['\\]/g, "\\$&")}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
      pageSize: String(Math.min(1000, Math.max(1, opts.limit ?? 1000))),
      fields: `nextPageToken,files(${FIELDS})`,
      spaces: "drive",
    });
    if (opts.cursor) q.set("pageToken", opts.cursor);
    const res = await this.call(`${API}/files?${q.toString()}`);
    if (!res.ok) throw await failure(this.provider, "list", res, classify);
    const page = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string };
    const entries: FileEntry[] = (page.files ?? [])
      .map((f) => ({ ...toStored(f), name: keyOf(f) ?? f.name ?? f.id }))
      .filter((e) => e.name.startsWith(opts.prefix ?? ""));
    return { entries, cursor: page.nextPageToken ?? null };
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
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }),
  });
  if (!res.ok) throw await failure("google-drive", "folder create", res, classify);
  return ((await res.json()) as { id: string }).id;
}
