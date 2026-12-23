import type {
  ConnectionProbe,
  ConnectionProbeReport,
  PhotoAsset,
  PhotosHealth,
  PhotosLibrary,
  PhotosTenant,
  ConnectionFiles,
  CreateTransfersInput,
  StorageTransfer,
  TransferState,
  FileIndexStatus,
  StorageConnection,
  StorageConnectionDetail,
  UpdateConnectionInput,
  StorageHealth,
  StorageProviderManifest,
  TimelineBucket,
} from "@saas/contracts/photos";

import type { Transport, RequestOptions } from "./transport.js";

export type { StorageManifestField, StorageProviderManifest, StorageProviderPreset, UpdateConnectionInput } from "@saas/contracts/photos";

export interface CreateConnectionInput {
  /** A provider id from `providers()`. */
  provider: string;
  label?: string;
  role?: "primary" | "backup" | "spare";
  /** s3-compatible: endpoint, bucket, region?, accessKeyId, secretAccessKey */
  credentials?: Record<string, string>;
  /** OAuth providers: the ref the OAuth callback returned to the console */
  integrationRef?: string;
  rootPath?: string;
  capBytes?: number | null;
  priority?: number;
}

export interface UploadResult {
  asset: PhotoAsset;
  duplicate: boolean;
  failed?: { connectionId: string; error: string }[];
}

/**
 * Photos and storage client (design §2.1, §2.2).
 *
 * Org-scoped: every method takes `orgId` first. Maps to photos-worker and
 * storage-hub-worker through the api-edge photos facade.
 */
export class PhotosClient {
  constructor(private readonly transport: Transport) {}

  private org(orgId: string): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}`;
  }

  /** GET /v1/organizations/:orgId/photos/health */
  health(orgId: string, opts: RequestOptions = {}): Promise<PhotosHealth> {
    return this.transport.request<PhotosHealth>({ method: "GET", path: `${this.org(orgId)}/photos/health` }, opts);
  }

  /** GET /v1/organizations/:orgId/storage/health */
  storageHealth(orgId: string, opts: RequestOptions = {}): Promise<StorageHealth> {
    return this.transport.request<StorageHealth>({ method: "GET", path: `${this.org(orgId)}/storage/health` }, opts);
  }

  /** POST …/photos/tenants: set up photos for the workspace (idempotent). */
  setup(orgId: string, opts: RequestOptions = {}): Promise<{ tenant: PhotosTenant; libraries: PhotosLibrary[] }> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/photos/tenants` }, opts);
  }

  /** GET …/photos/tenants/current */
  current(orgId: string, opts: RequestOptions = {}): Promise<{ tenant: PhotosTenant; libraries: PhotosLibrary[] }> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/tenants/current` }, opts);
  }

  /** POST …/photos/libraries/:lib/assets, the file as the body. */
  async upload(orgId: string, libraryId: string, file: Blob, meta: { filename?: string; takenAt?: string } = {}): Promise<UploadResult> {
    const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
    if (meta.filename) headers["x-pixelroll-filename"] = meta.filename;
    if (meta.takenAt) headers["x-pixelroll-taken-at"] = meta.takenAt;
    const res = await this.transport.raw("POST", `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/assets`, { body: file, headers });
    return ((await res.json()) as { data: UploadResult }).data;
  }

  /** GET …/photos/libraries/:lib/buckets: month buckets, newest first. */
  buckets(orgId: string, libraryId: string, opts: RequestOptions = {}): Promise<TimelineBucket[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/buckets` }, opts);
  }

  /** GET …/photos/libraries/:lib/buckets/:YYYY-MM, a page of assets. */
  bucket(orgId: string, libraryId: string, bucket: string, cursor?: string, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<PhotoAsset[]>(
      { method: "GET", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/buckets/${bucket}`, query: { cursor } },
      opts,
    );
  }

  /** An asset's thumbnail, preview or original, as a Blob. */
  async file(orgId: string, assetId: string, part: "thumbnail" | "preview" | "original"): Promise<Blob> {
    const res = await this.transport.raw("GET", `${this.org(orgId)}/photos/assets/${encodeURIComponent(assetId)}/${part}`);
    return res.blob();
  }

  /** GET …/storage/providers */
  providers(orgId: string, opts: RequestOptions = {}): Promise<StorageProviderManifest[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/providers` }, opts);
  }

  /** GET …/storage/connections */
  connections(orgId: string, opts: RequestOptions = {}): Promise<StorageConnection[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/connections` }, opts);
  }

  /** POST …/storage/connections: proves the connection with a test file first. */
  addConnection(orgId: string, input: CreateConnectionInput, opts: RequestOptions = {}): Promise<StorageConnection> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections`, body: input }, opts);
  }

  /** PATCH …/storage/connections/:con */
  updateConnection(orgId: string, connectionId: string, patch: UpdateConnectionInput, opts: RequestOptions = {}): Promise<StorageConnection> {
    return this.transport.request({ method: "PATCH", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}`, body: patch }, opts);
  }

  /** GET …/storage/connections/:con, with how many copies it holds. */
  connection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<StorageConnectionDetail> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}` }, opts);
  }

  /**
   * POST …/storage/connections/:con:reauth: a new credential for the same
   * storage. For keys, fields left out that are not secret stay as they were.
   */
  reconnect(orgId: string, connectionId: string, input: { credentials: Record<string, string> } | { integrationRef: string }, opts: RequestOptions = {}): Promise<StorageConnection> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}:reauth`, body: input }, opts);
  }

  /** POST …/storage/connections/:con/drain: nothing new goes to it, so that it can be emptied and removed. */
  drainConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<StorageConnectionDetail> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}/drain` }, opts);
  }

  /** GET …/storage/connections/:con/files: what is in a folder on it, from the file index. */
  connectionFiles(orgId: string, connectionId: string, query: { prefix?: string; cursor?: string; limit?: number } = {}, opts: RequestOptions = {}): Promise<ConnectionFiles> {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}/files${q ? `?${q}` : ""}` }, opts);
  }

  /** POST …/storage/connections/:con/files:refresh: look for changes now, or list everything again. */
  refreshFiles(orgId: string, connectionId: string, input: { full?: boolean } = {}, opts: RequestOptions = {}): Promise<FileIndexStatus> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}/files:refresh`, body: input }, opts);
  }

  /** POST …/storage/transfers: copies or moves files between two connections, in the background. */
  createTransfers(orgId: string, input: CreateTransfersInput, opts: RequestOptions = {}): Promise<StorageTransfer[]> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/transfers`, body: input }, opts);
  }

  /** GET …/storage/transfers, newest first. */
  transfers(orgId: string, query: { state?: TransferState; limit?: number } = {}, opts: RequestOptions = {}): Promise<StorageTransfer[]> {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/transfers${q ? `?${q}` : ""}` }, opts);
  }

  /** POST …/storage/transfers/:trf:cancel (one that has not started) or :retry (one that failed). */
  transferAction(orgId: string, transferId: string, action: "cancel" | "retry", opts: RequestOptions = {}): Promise<StorageTransfer> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/transfers/${encodeURIComponent(transferId)}:${action}` }, opts);
  }

  /** POST …/storage/connections/:con:probe: checks its credential, quota, speed and a write. */
  probeConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<ConnectionProbeReport> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}:probe` }, opts);
  }

  /** GET …/storage/connections/:con/probes: its health history, newest first. */
  connectionProbes(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<ConnectionProbe[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}/probes` }, opts);
  }

  /** DELETE …/storage/connections/:con (409 not_drained while it holds copies). */
  removeConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<{ id: string; state: "removed" }> {
    return this.transport.request({ method: "DELETE", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}` }, opts);
  }

  /** POST …/storage/connections/:provider:connect → the consent URL to send the browser to. */
  connectStorage(orgId: string, provider: string, input: { returnTo: string; access?: string; reconnect?: boolean }, opts: RequestOptions = {}): Promise<{ url: string }> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(provider)}:connect`, body: input }, opts);
  }
}

export interface ImmichServer {
  id: string;
  name: string;
  slug: string;
  /** What to type into the Immich app's "Server endpoint URL". */
  url: string;
  state: "active" | "paused";
  appVersion: string;
  libraryIds: string[];
  createdAt: string;
}

export interface ImmichAppPassword {
  id: string;
  label: string;
  email: string;
  createdAt: string;
  lastUsedAt?: string | null;
}

export interface ImmichSession {
  id: string;
  userId: string;
  deviceType: string | null;
  lastSeenAt: string;
  createdAt: string;
}

/** Virtual Immich servers (immich-server design §2): an add-on over the photos API. */
export class ImmichServersClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}/immich-servers`;
  }

  list(orgId: string, opts: RequestOptions = {}): Promise<ImmichServer[]> {
    return this.transport.request({ method: "GET", path: this.base(orgId) }, opts);
  }

  create(orgId: string, input: { name: string; slug?: string; libraryIds?: string[] }, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "POST", path: this.base(orgId), body: input }, opts);
  }

  rename(orgId: string, id: string, name: string, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "PATCH", path: `${this.base(orgId)}/${encodeURIComponent(id)}`, body: { name } }, opts);
  }

  pause(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(id)}:pause` }, opts);
  }

  resume(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(id)}:resume` }, opts);
  }

  /** Deletes the server's sessions, keys and name; photos are not touched. */
  remove(orgId: string, id: string, opts: RequestOptions = {}): Promise<{ id: string; state: "deleted" }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${encodeURIComponent(id)}` }, opts);
  }

  sessions(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichSession[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/${encodeURIComponent(id)}/sessions` }, opts);
  }

  /** The signed-in user's app passwords for this server (labels only). */
  appPasswords(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichAppPassword[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/${encodeURIComponent(id)}/app-passwords` }, opts);
  }

  /** Creates an app password; the response is the only time it is shown. */
  createAppPassword(orgId: string, id: string, label: string, opts: RequestOptions = {}): Promise<ImmichAppPassword & { password: string }> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(id)}/app-passwords`, body: { label } }, opts);
  }

  deleteAppPassword(orgId: string, id: string, passwordId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${encodeURIComponent(id)}/app-passwords/${encodeURIComponent(passwordId)}` }, opts);
  }

  /** Approves the app's "Login with OAuth": returns where to send the browser back to the app. */
  approveOAuth(orgId: string, id: string, input: { redirectUri: string; state?: string; codeChallenge?: string }, opts: RequestOptions = {}): Promise<{ redirect: string }> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(id)}/oauth-codes`, body: input }, opts);
  }

  revokeSession(orgId: string, id: string, sessionId: string, opts: RequestOptions = {}): Promise<{ id: string; revoked: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}` }, opts);
  }
}
