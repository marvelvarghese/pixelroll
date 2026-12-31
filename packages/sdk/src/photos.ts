import type {
  RemovedConnection, ConnectionProbe,
  ConnectionProbeReport,
  CreateLibraryInput,
  EncryptedUpload,
  InspectedFile,
  LibraryEncryption, StartEncryptionInput,
  LibraryMember,
  PhotoAsset,
  PhotoAssetDetail,
  PhotosHealth,
  PhotosJobs,
  PhotosLibrary,
  PhotosSetup,
  UpdateLibraryInput,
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

import { decryptFile, encryptFile, newFileId, PhotoEncryptionError, sealMetadata, type LibraryKey } from "./photo-encryption.js";
import type { AgentPairing, HomeAgent } from "@saas/contracts/agents";
import type { Transport, RequestOptions } from "./transport.js";

export type { AgentFolder, AgentPairing, HomeAgent } from "@saas/contracts/agents";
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
  /** home-agent: which agent, and which of the folders it offers. */
  agentId?: string;
  folder?: string;
  rootPath?: string;
  capBytes?: number | null;
  priority?: number;
  /** After `place_unknown`: a connection that may reach the same storage does not answer, and a person says this is another place. */
  separate?: boolean;
}

export interface UploadResult {
  asset: PhotoAsset;
  duplicate: boolean;
  failed?: { connectionId: string; error: string }[];
}

export interface UploadMeta {
  filename?: string;
  takenAt?: string;
  /** For a live photo's still: the asset id of its video, uploaded just before. */
  liveVideoId?: string;
  /** The folder it is in on the person's own disk, "Camera/2023", for the folder view. */
  folder?: string;
}

/** A smaller picture of a photo, made in the app: PixelRoll cannot make one of a photo it cannot read. */
export interface PhotoStill {
  part: "thumbnail" | "preview";
  image: Blob;
  width: number;
  height: number;
}

export interface EncryptedUploadMeta {
  filename?: string;
  takenAt?: string;
  kind?: "image" | "video" | "raw";
  width?: number;
  height?: number;
  durationMs?: number;
  /** Camera, place, words: whatever the app read from the file. Sent encrypted. */
  details?: Record<string, unknown>;
  stills?: PhotoStill[];
}

/** Whose photos, and which: this person's libraries unless it says otherwise. */
export interface TimelineFilter {
  libraryId?: string;
  /** Partners' photos too, those this person wants in their timeline. */
  partners?: boolean;
  /** One partner's timeline, and nothing else. */
  ownerId?: string;
  visibility?: "timeline" | "archive" | "locked";
  favourite?: boolean;
  /** Only photos, or only videos. */
  kind?: "image" | "video";
  /** A tag's name; the tags under it count too. */
  tag?: string;
  /** One photo for each stack. */
  collapseStacks?: boolean;
}

const timelineQuery = (f: TimelineFilter): Record<string, string | undefined> => ({
  library: f.libraryId,
  partners: f.partners ? "true" : undefined,
  owner: f.ownerId,
  visibility: f.visibility,
  favourite: f.favourite === undefined ? undefined : String(f.favourite),
  kind: f.kind,
  tag: f.tag,
  stacks: f.collapseStacks ? "collapse" : undefined,
});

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
  setup(orgId: string, opts: RequestOptions = {}): Promise<PhotosSetup> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/photos/tenants` }, opts);
  }

  /** GET …/photos/tenants/current */
  current(orgId: string, opts: RequestOptions = {}): Promise<PhotosSetup> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/tenants/current` }, opts);
  }

  /** PATCH …/photos/libraries/:lib, by its owner: its name, and which storage policy its photos follow (null: the workspace's default). `acceptCompliance` where that policy locks for good. */
  updateLibrary(orgId: string, libraryId: string, patch: UpdateLibraryInput, opts: RequestOptions = {}): Promise<PhotosLibrary> {
    return this.transport.request({ method: "PATCH", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}`, body: patch }, opts);
  }

  /** POST …/photos/libraries: another library of this person's. With `encryption` (from `LibraryKey.wrap`) it is encrypted from the start, where `current().encryptedLibraries` says that is offered. */
  createLibrary(orgId: string, input: CreateLibraryInput, opts: RequestOptions = {}): Promise<PhotosLibrary> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/photos/libraries`, body: input }, opts);
  }

  /** GET …/photos/libraries/:lib/encryption: what `openWithPassphrase` needs. */
  libraryEncryption(orgId: string, libraryId: string, opts: RequestOptions = {}): Promise<LibraryEncryption> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/encryption` }, opts);
  }

  /** PUT …/photos/libraries/:lib/encryption: encrypts a library that has no photos yet, where `current().encryptedLibraries` says that is offered, or gives its key another passphrase. */
  setLibraryEncryption(orgId: string, libraryId: string, input: StartEncryptionInput, opts: RequestOptions = {}): Promise<LibraryEncryption> {
    return this.transport.request({ method: "PUT", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/encryption`, body: input }, opts);
  }

  /**
   * Encrypts a photo here and uploads it, with a thumbnail and a preview when they
   * are given (`browserStills` makes them in a browser). What it is called, its
   * type and `details` go along encrypted; when it was taken, its kind and its
   * size in pixels do not, for the timeline.
   */
  async uploadEncrypted(orgId: string, libraryId: string, key: LibraryKey, file: Blob, meta: EncryptedUploadMeta = {}, opts: Pick<RequestOptions, "signal"> = {}): Promise<UploadResult> {
    const fileId = newFileId();
    opts.signal?.throwIfAborted();
    const sealed = await encryptFile(key, fileId, "original", file);
    const kind = meta.kind ?? (file.type.startsWith("video/") ? "video" : "image");
    const details = { ...meta.details, ...(meta.filename ? { name: meta.filename } : {}), ...(file.type ? { mime: file.type } : {}) };
    const about: EncryptedUpload = {
      keyId: key.keyId, fileId, plainBytes: file.size, kind, duplicateTag: await key.duplicateTag(file), metadata: await sealMetadata(key, fileId, details),
      ...(meta.width ? { width: meta.width } : {}), ...(meta.height ? { height: meta.height } : {}), ...(meta.durationMs ? { durationMs: meta.durationMs } : {}),
    };
    const headers: Record<string, string> = { "content-type": "application/octet-stream", "x-pixelroll-encryption": btoa(JSON.stringify(about)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
    if (meta.takenAt) headers["x-pixelroll-taken-at"] = meta.takenAt;
    opts.signal?.throwIfAborted();
    const res = await this.transport.raw("POST", `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/assets`, { body: new Blob([sealed]), headers, ...(opts.signal ? { signal: opts.signal } : {}) });
    const out = ((await res.json()) as { data: UploadResult }).data;
    // What the server answers names the photo that the thumbnail is encrypted for: only the one that was just sent.
    if (!out.duplicate && (out.asset.encrypted?.fileId !== fileId || out.asset.encrypted.keyId !== key.keyId)) throw new PhotoEncryptionError("damaged", "The server answered with another photo");
    // A photo that was there before has its own, made with its own file id.
    if (!out.duplicate) for (const still of meta.stills ?? []) await this.uploadEncryptedStill(orgId, key, out.asset, still, opts);
    return out;
  }

  /** PUT …/photos/assets/:ast/encrypted/thumbnail | preview, encrypted here. Also to make one again that was lost. */
  async uploadEncryptedStill(orgId: string, key: LibraryKey, asset: Pick<PhotoAsset, "id" | "encrypted">, still: PhotoStill, opts: Pick<RequestOptions, "signal"> = {}): Promise<void> {
    if (!asset.encrypted) throw new TypeError("this photo is not encrypted");
    opts.signal?.throwIfAborted();
    const sealed = await encryptFile(key, asset.encrypted.fileId, still.part, still.image);
    opts.signal?.throwIfAborted();
    await this.transport.raw("PUT", `${this.org(orgId)}/photos/assets/${encodeURIComponent(asset.id)}/encrypted/${still.part}?width=${still.width}&height=${still.height}`, { body: new Blob([sealed]), headers: { "content-type": "application/octet-stream" }, ...(opts.signal ? { signal: opts.signal } : {}) });
  }

  /** One of an encrypted photo's files, decrypted here. */
  async encryptedFile(orgId: string, key: LibraryKey, asset: Pick<PhotoAsset, "id" | "encrypted">, part: "thumbnail" | "preview" | "original"): Promise<Uint8Array> {
    if (!asset.encrypted) throw new TypeError("this photo is not encrypted");
    return decryptFile(key, await this.file(orgId, asset.id, part), { fileId: asset.encrypted.fileId, part });
  }

  /** POST …/photos/libraries/:lib/assets, the file as the body. */
  async upload(orgId: string, libraryId: string, file: Blob, meta: UploadMeta = {}, opts: Pick<RequestOptions, "signal"> = {}): Promise<UploadResult> {
    const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
    // A header holds only Latin-1; the server decodes this.
    if (meta.filename) headers["x-pixelroll-filename"] = encodeURIComponent(meta.filename);
    if (meta.takenAt) headers["x-pixelroll-taken-at"] = meta.takenAt;
    if (meta.folder) headers["x-pixelroll-folder"] = encodeURIComponent(meta.folder);
    if (meta.liveVideoId) headers["x-pixelroll-live-video"] = meta.liveVideoId;
    const res = await this.transport.raw("POST", `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/assets`, { body: file, headers, ...(opts.signal ? { signal: opts.signal } : {}) });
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

  /** GET …/photos/assets/:ast, with its camera, place and words. */
  asset(orgId: string, assetId: string, opts: RequestOptions = {}): Promise<PhotoAssetDetail> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/assets/${encodeURIComponent(assetId)}` }, opts);
  }

  /** GET …/photos/jobs: what the pipeline has left to do, and what it gave up on. */
  jobs(orgId: string, libraryId?: string, opts: RequestOptions = {}): Promise<PhotosJobs> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/jobs`, query: { library: libraryId } }, opts);
  }

  /** POST …/photos/jobs:retry: runs failed and stuck files again, up to 100 a call. */
  retryJobs(orgId: string, input: { libraryId?: string; assetIds?: string[] } = {}, opts: RequestOptions = {}): Promise<{ started: number; more: boolean }> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/photos/jobs:retry`, body: input }, opts);
  }

  /** POST …/photos/assets:inspect: what PixelRoll would make of a file; nothing is stored. */
  async inspect(orgId: string, file: Blob, filename?: string): Promise<InspectedFile> {
    const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
    if (filename) headers["x-pixelroll-filename"] = encodeURIComponent(filename);
    const res = await this.transport.raw("POST", `${this.org(orgId)}/photos/assets:inspect`, { body: file, headers });
    return ((await res.json()) as { data: InspectedFile }).data;
  }

  /** GET …/photos/timeline/buckets: this person's months, across their libraries; with `covers`, one photo to show for each. */
  timeline(orgId: string, filter: TimelineFilter & { covers?: boolean } = {}, opts: RequestOptions = {}): Promise<TimelineBucket[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/timeline/buckets`, query: { ...timelineQuery(filter), covers: filter.covers ? "true" : undefined } }, opts);
  }

  /** GET …/photos/timeline/buckets/:YYYY-MM, a page of assets: newest first, or oldest first with `order`. */
  timelineBucket(orgId: string, bucket: string, filter: TimelineFilter & { order?: "asc" | "desc" } = {}, cursor?: string, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<PhotoAsset[]>({ method: "GET", path: `${this.org(orgId)}/photos/timeline/buckets/${bucket}`, query: { ...timelineQuery(filter), order: filter.order, cursor } }, opts);
  }

  /** GET …/photos/libraries/:lib/members */
  libraryMembers(orgId: string, libraryId: string, opts: RequestOptions = {}): Promise<LibraryMember[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/members` }, opts);
  }

  /** Lets someone in the workspace see all of a library, or add to it too. */
  setLibraryMember(orgId: string, libraryId: string, userId: string, role: "editor" | "viewer", opts: RequestOptions = {}): Promise<LibraryMember> {
    return this.transport.request({ method: "PUT", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/members/${encodeURIComponent(userId)}`, body: { role } }, opts);
  }

  removeLibraryMember(orgId: string, libraryId: string, userId: string, opts: RequestOptions = {}): Promise<{ userId: string; removed: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.org(orgId)}/photos/libraries/${encodeURIComponent(libraryId)}/members/${encodeURIComponent(userId)}` }, opts);
  }

  /** An asset's thumbnail, preview, file as it is shown (`full`: of an edited photo the edited picture) or original; a video to play; or a live photo's video. */
  async file(orgId: string, assetId: string, part: "thumbnail" | "preview" | "full" | "original" | "playback" | "motion", { version, ...opts }: { signal?: AbortSignal; /** Anything that differs once the photo has another file: browsers keep a picture for a day under one address. */ version?: string } = {}): Promise<Blob> {
    const res = await this.transport.raw("GET", `${this.org(orgId)}/photos/assets/${encodeURIComponent(assetId)}/${part}${version ? `?v=${encodeURIComponent(version)}` : ""}`, opts);
    return res.blob();
  }

  /** GET …/storage/providers */
  providers(orgId: string, opts: RequestOptions = {}): Promise<StorageProviderManifest[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/providers` }, opts);
  }

  /** GET …/storage/agents: the programs people run at home for this workspace. */
  agents(orgId: string, opts: RequestOptions = {}): Promise<HomeAgent[]> {
    return this.transport.request({ method: "GET", path: `${this.org(orgId)}/storage/agents` }, opts);
  }

  /** POST …/storage/agents:pair: a code to type in at home, shown this once. */
  pairAgent(orgId: string, input: { name: string }, opts: RequestOptions = {}): Promise<AgentPairing> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/agents:pair`, body: input }, opts);
  }

  /** PATCH …/storage/agents/:agt */
  renameAgent(orgId: string, agentId: string, input: { name: string }, opts: RequestOptions = {}): Promise<HomeAgent> {
    return this.transport.request({ method: "PATCH", path: `${this.org(orgId)}/storage/agents/${encodeURIComponent(agentId)}`, body: input }, opts);
  }

  /** DELETE …/storage/agents/:agt: it can do nothing more from this moment. */
  revokeAgent(orgId: string, agentId: string, opts: RequestOptions = {}): Promise<{ id: string; revoked: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.org(orgId)}/storage/agents/${encodeURIComponent(agentId)}` }, opts);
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
  reconnect(orgId: string, connectionId: string, input: { credentials: Record<string, string> } | { integrationRef: string } | { agentId: string; folder: string; rootPath?: string; /** A person says that it is another place than the connection that does not answer. */ separate?: boolean }, opts: RequestOptions = {}): Promise<StorageConnection> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}:reauth`, body: input }, opts);
  }

  /** POST …/storage/connections/:con/drain: nothing new goes to it, so that it can be emptied and removed. */
  drainConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<StorageConnectionDetail> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}/drain` }, opts);
  }

  /** POST …/storage/connections/:con/trash:empty: files of deleted photos go from its trash folder now, and cannot be brought back. */
  emptyConnectionTrash(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<StorageConnectionDetail> {
    return this.transport.request({ method: "POST", path: `${this.org(orgId)}/storage/connections/${encodeURIComponent(connectionId)}/trash:empty` }, opts);
  }

  /** GET …/storage/connections/:con/files: what is in a folder on it, from the file index. */
  connectionFiles(orgId: string, connectionId: string, query: { prefix?: string; cursor?: string; limit?: number } = {}, opts: RequestOptions = {}): Promise<ConnectionFiles> {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== "").map(([k, v]): [string, string] => [k, String(v)])).toString();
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
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]): [string, string] => [k, String(v)])).toString();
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
  removeConnection(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<RemovedConnection> {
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
  /** Who may sign in: everyone in the workspace, or the server's `members`. */
  access: "everyone" | "members";
  libraryIds: string[];
  /** The same libraries; a name only for those the asker is in. */
  libraries: { id: string; name: string | null }[];
  /** The asker is one of its people, so may sign the app in. */
  canSignIn: boolean;
  /** The asker may change this server: an owner or admin of the workspace. */
  canManage: boolean;
  createdAt: string;
  /** For those who may change it: the people chosen for it, and whoever else has signed in. */
  members?: ImmichServerMember[];
  /** For those who may change it: how many devices are signed in. */
  devices?: number;
  /** Whether a domain of one's own can be added here at all. */
  customHostnames: boolean;
  /** For those who may change it. */
  customHostname?: ImmichHostname | null;
}

/** A server at its owner's own domain. */
export interface ImmichHostname {
  hostname: string;
  /** Served once `active`: proven to be its owner's, and with a certificate. */
  state: "pending" | "active";
  /** What to add at the domain's DNS provider. */
  records: { type: "CNAME" | "TXT"; name: string; value: string }[];
  problem: string | null;
}

/** For Immich's command line and other tools; one person's, for one server. */
export interface ImmichApiKey {
  id: string;
  name: string;
  permissions: string[];
  createdAt: string;
}

export interface ImmichServerMember {
  userId: string;
  /** `admin` is what the Immich app shows as an administrator. */
  role: "admin" | "user";
  chosen: boolean;
  email: string | null;
}

/** What can be chosen about a server. `libraryIds` and `members` replace what was there. */
export interface ImmichServerChoices {
  name?: string;
  libraryIds?: string[];
  access?: "everyone" | "members";
  members?: { userId: string; role?: "admin" | "user" }[];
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
  email: string | null;
  deviceType: string | null;
  deviceOs: string | null;
  appVersion: string | null;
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

  create(orgId: string, input: ImmichServerChoices & { name: string; slug?: string }, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "POST", path: this.base(orgId), body: input }, opts);
  }

  rename(orgId: string, id: string, name: string, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "PATCH", path: `${this.base(orgId)}/${encodeURIComponent(id)}`, body: { name } }, opts);
  }

  get(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/${encodeURIComponent(id)}` }, opts);
  }

  /** Whoever is no longer let in is signed out, and their app passwords there end. */
  update(orgId: string, id: string, input: ImmichServerChoices, opts: RequestOptions = {}): Promise<ImmichServer> {
    return this.transport.request({ method: "PATCH", path: `${this.base(orgId)}/${encodeURIComponent(id)}`, body: input }, opts);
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

  /** The signed-in user's API keys for this server. */
  apiKeys(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichApiKey[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/${encodeURIComponent(id)}/api-keys` }, opts);
  }

  /** Creates an API key, for everything when `permissions` is left out; the response is the only time it is shown. */
  createApiKey(orgId: string, id: string, input: { name?: string; permissions?: string[] }, opts: RequestOptions = {}): Promise<ImmichApiKey & { secret: string }> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(id)}/api-keys`, body: input }, opts);
  }

  deleteApiKey(orgId: string, id: string, keyId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${encodeURIComponent(id)}/api-keys/${encodeURIComponent(keyId)}` }, opts);
  }

  /** The server's own domain, as Cloudflare has it now; null for none. */
  hostname(orgId: string, id: string, opts: RequestOptions = {}): Promise<ImmichHostname | null> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/${encodeURIComponent(id)}/custom-hostname` }, opts);
  }

  setHostname(orgId: string, id: string, hostname: string, opts: RequestOptions = {}): Promise<ImmichHostname> {
    return this.transport.request({ method: "PUT", path: `${this.base(orgId)}/${encodeURIComponent(id)}/custom-hostname`, body: { hostname } }, opts);
  }

  removeHostname(orgId: string, id: string, opts: RequestOptions = {}): Promise<{ hostname: string; removed: true }> {
    return this.transport.request({ method: "DELETE", path: `${this.base(orgId)}/${encodeURIComponent(id)}/custom-hostname` }, opts);
  }
}
