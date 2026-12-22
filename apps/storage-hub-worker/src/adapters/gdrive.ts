import { AdapterError, type StorageAdapter, type StoredObject } from "./types.js";

// Google Drive v3 adapter. Files live under the connection's folder; the
// adapter addresses them by Drive file id (Drive has no paths), and the
// replica row stores that id as its `path`.

export interface DriveConfig {
  /** Short-lived access token, minted per call by integrations custody. */
  accessToken?: string;
  /** Or a refresh grant the adapter exchanges once per instance. */
  refresh?: { clientId: string; clientSecret: string; refreshToken: string };
  /** Drive folder id the connection's root_path resolves to. */
  folderId: string;
  label?: string;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const TOKEN = "https://oauth2.googleapis.com/token";
const FILE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

export class DriveAdapter implements StorageAdapter {
  readonly provider = "google-drive";
  readonly label: string;
  private token: string | undefined;

  constructor(
    private readonly cfg: DriveConfig,
    private readonly fetchFn: FetchFn = (i, init) => fetch(i, init),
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
    if (!res.ok) throw new AdapterError(this.provider, res.status, "token refresh failed");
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
    const boundary = `pixelroll${crypto.randomUUID().replace(/-/g, "")}`;
    const meta = JSON.stringify({ name: key.split("/").pop(), parents: [this.cfg.folderId], appProperties: { pixelrollKey: key } });
    const enc = new TextEncoder();
    const head = enc.encode(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${contentType}\r\n\r\n`,
    );
    const tail = enc.encode(`\r\n--${boundary}--`);
    const payload = new Uint8Array(head.byteLength + body.byteLength + tail.byteLength);
    payload.set(head, 0);
    payload.set(body, head.byteLength);
    payload.set(tail, head.byteLength + body.byteLength);
    const res = await this.call(`${UPLOAD}/files?uploadType=multipart&fields=id,md5Checksum,size`, {
      method: "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body: payload,
    });
    if (!res.ok) throw new AdapterError(this.provider, res.status, `upload failed (${res.status})`);
    const file = (await res.json()) as { id: string; md5Checksum?: string; size?: string };
    return { path: file.id, providerChecksum: file.md5Checksum ?? null, checksumKind: "md5", sizeBytes: Number(file.size ?? body.byteLength) };
  }

  async overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    const res = await this.call(`${UPLOAD}/files/${this.checkId(path)}?uploadType=media&fields=id,md5Checksum,size`, {
      method: "PATCH",
      headers: { "content-type": contentType },
      body: new Uint8Array(body),
    });
    if (!res.ok) throw new AdapterError(this.provider, res.status, `overwrite failed (${res.status})`);
    const f = (await res.json()) as { id: string; md5Checksum?: string; size?: string };
    return { path: f.id, providerChecksum: f.md5Checksum ?? null, checksumKind: "md5", sizeBytes: Number(f.size ?? body.byteLength) };
  }

  async get(path: string): Promise<Response | null> {
    const res = await this.call(`${API}/files/${this.checkId(path)}?alt=media`);
    if (res.status === 404) return null;
    if (!res.ok) throw new AdapterError(this.provider, res.status, `download failed (${res.status})`);
    return res;
  }

  async head(path: string): Promise<StoredObject | null> {
    const res = await this.call(`${API}/files/${this.checkId(path)}?fields=id,md5Checksum,size,trashed`);
    if (res.status === 404) return null;
    if (!res.ok) throw new AdapterError(this.provider, res.status, `metadata failed (${res.status})`);
    const f = (await res.json()) as { id: string; md5Checksum?: string; size?: string; trashed?: boolean };
    if (f.trashed) return null;
    return { path: f.id, providerChecksum: f.md5Checksum ?? null, checksumKind: "md5", sizeBytes: Number(f.size ?? 0) };
  }

  async delete(path: string): Promise<void> {
    const res = await this.call(`${API}/files/${this.checkId(path)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new AdapterError(this.provider, res.status, `delete failed (${res.status})`);
  }
}

/** Creates a folder in the user's Drive (in the root) and returns its id. */
export async function createDriveFolder(accessToken: string, name: string, fetchFn: FetchFn = (i, init) => fetch(i, init)): Promise<string> {
  const res = await fetchFn(`${API}/files?fields=id`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }),
  });
  if (!res.ok) throw new AdapterError("google-drive", res.status, `folder create failed (${res.status})`);
  return ((await res.json()) as { id: string }).id;
}
