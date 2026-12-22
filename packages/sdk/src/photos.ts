import type {
  PhotoAsset,
  PhotosHealth,
  PhotosLibrary,
  PhotosTenant,
  StorageConnection,
  StorageHealth,
  TimelineBucket,
} from "@saas/contracts/photos";

import type { Transport, RequestOptions } from "./transport.js";

export interface StorageManifestField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface StorageProviderManifest {
  id: "s3-compatible" | "google-drive";
  displayName: string;
  connect: "keys" | "oauth";
  fields: StorageManifestField[];
  notes: string;
}

export interface CreateConnectionInput {
  provider: "s3-compatible" | "google-drive";
  label?: string;
  role?: "primary" | "backup" | "spare";
  /** s3-compatible: endpoint, bucket, region?, accessKeyId, secretAccessKey */
  credentials?: Record<string, string>;
  /** google-drive: the ref the OAuth callback returned to the console */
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
  updateConnection(orgId: string, connectionId: string, patch: Partial<Pick<CreateConnectionInput, "label" | "role" | "capBytes" | "priority">> & { state?: "active" | "paused" }, opts: RequestOptions = {}): Promise<StorageConnection> {
    return this.transport.request({ method: "PATCH", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}`, body: patch }, opts);
  }

  /** DELETE …/storage/connections/:con (409 not_drained while it holds copies). */
  removeConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<{ id: string; state: "removed" }> {
    return this.transport.request({ method: "DELETE", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}` }, opts);
  }

  /** POST …/storage/connections/google-drive:connect → the consent URL to send the browser to. */
  connectGoogleDrive(orgId: string, returnTo: string, opts: RequestOptions = {}): Promise<{ url: string }> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/google-drive:connect`, body: { returnTo } }, opts);
  }
}
