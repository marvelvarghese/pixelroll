// Wire types for the photos and storage surfaces (design §2.1, §2.2), in the
// baseline `{ data, meta }` envelope. The native API is PixelRoll's own; the
// Immich gateway maps onto it and never changes these shapes (design §5).

import type { DrainProgress, RepairReason } from "./placement.js";

export interface ProbeResult {
  bound: boolean;
  ok: boolean;
  latencyMs?: number;
  detail?: unknown;
  error?: string;
}

/** GET /v1/organizations/{org}/photos/health */
export interface PhotosHealth {
  service: "photos-worker";
  environment: string;
  status: "ok" | "degraded";
  checks: {
    controlShard: ProbeResult;
    indexShards: ProbeResult[];
    images: ProbeResult;
    media: ProbeResult;
    workflow: ProbeResult;
    storageHub: ProbeResult;
  };
}

/**
 * GET /v1/organizations/{org}/storage/health. `connections`, `replicas` and
 * `repairs` are null, and `status` is degraded, when they could not be counted:
 * that is not the same as none, and must not be shown as "all is well".
 */
export interface StorageHealth {
  service: "storage-hub-worker";
  environment: string;
  status: "ok" | "degraded";
  controlShard: ProbeResult;
  poolLedger: ProbeResult;
  connections: { total: number; tripped: number } | null;
  replicas: { underReplicated: number; lastCopy: number; lost: number } | null;
  /** Photos in the repair queue, by why they are there; GET …/storage/repairs lists them. */
  repairs: { waiting: number; byReason: Partial<Record<RepairReason, number>> } | null;
  lastScrub: { kind: string; startedAt: string; checked: number; missing: number; mismatch: number; repaired: number } | null;
}

export type ReplicaState = "ok" | "under" | "last_copy" | "lost";
export type AssetKind = "image" | "video" | "raw" | "live";
export type ConnectionRole = "primary" | "backup" | "spare";
export type ConnectionMode = "rw" | "ro" | "append" | "import";
export type ConnectionTier = "hot" | "warm" | "cold";
export type BreakerState = "closed" | "open" | "half_open";
export type ConnectionState = "active" | "paused" | "draining" | "removed";

export interface PhotosTenant {
  id: string;
  orgId: string;
  projectId: string;
  createdAt: string;
}

/** POST …/photos/tenants and GET …/photos/tenants/current. */
export interface PhotosSetup {
  tenant: PhotosTenant;
  libraries: PhotosLibrary[];
  /** Whether a library can become encrypted here; otherwise that answers `feature_off`. Missing: no. Libraries that are encrypted work either way. */
  encryptedLibraries?: boolean;
}

export interface PhotosLibrary {
  id: string;
  tenantId: string;
  name: string;
  policyId: string | null;
  homeConnectionId: string | null;
  /** What the person asking may do in it. */
  role: "owner" | "editor" | "viewer";
  /** Its photos are encrypted in people's own apps, with this key; null: they are not. */
  encryption: { keyId: string } | null;
  createdAt: string;
}

/**
 * GET|PUT …/photos/libraries/{lib}/encryption: what the server keeps of a
 * library's key. None of it opens a photo without the passphrase, which is never
 * sent. `@saas/sdk` (photo-encryption.ts) makes and opens it.
 */
export interface LibraryEncryption {
  /** 16 hex digits, made from the key; every encrypted file says them. */
  keyId: string;
  /** 32 hex digits: proves that a typed recovery key is this library's. */
  keyCheck: string;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; /** base64 */ salt: string };
  /** base64: the library key under AES-256-GCM, its nonce first. */
  wrappedKey: string;
}

/** PATCH …/photos/libraries/{lib}, by its owner. */
export interface UpdateLibraryInput {
  name?: string;
  /** Which storage policy its photos follow; null: the workspace's default. */
  policyId?: string | null;
  /** Needed when the library comes under a policy with a `compliance` lock (`confirmation_required`): nobody can delete those photos before their days are over. */
  acceptCompliance?: boolean;
  /** With it: the policy the person saw (`details.policies`). Refused (`conflict`) if it is no longer that version, or another. */
  acceptedPolicies?: { id: string; version: number }[];
}

/** POST …/photos/libraries: another library of one's own; with `encryption`, an encrypted one from the start. */
export interface CreateLibraryInput {
  name: string;
  encryption?: LibraryEncryption;
  /** Needed with `encryption`, as in `StartEncryptionInput`. */
  recoveryKeySaved?: true;
}

/** PUT …/photos/libraries/{lib}/encryption. A new passphrase for a library that is encrypted needs no `recoveryKeySaved`. */
export interface StartEncryptionInput extends LibraryEncryption {
  /**
   * The person was told that a lost key means lost photos and that PixelRoll
   * cannot help, and said that they saved the recovery key. Without it a library
   * does not become encrypted (`consent_required`).
   */
  recoveryKeySaved?: true;
}

/** Header `x-pixelroll-encryption` on an upload to an encrypted library: this as JSON, in base64url. */
export interface EncryptedUpload {
  keyId: string;
  /** 32 hex digits: in the header of each of the photo's files. */
  fileId: string;
  /** The file's size before it was encrypted. */
  plainBytes: number;
  kind: "image" | "video" | "raw";
  /** 40 hex digits: the same for the same photo in the same library. */
  duplicateTag: string;
  width?: number;
  height?: number;
  durationMs?: number;
  /** base64: its name, type, camera and place, encrypted. */
  metadata?: string;
}

/** Someone who sees all of a library; an editor also adds to it and changes it. */
export interface LibraryMember {
  userId: string;
  role: "owner" | "editor" | "viewer";
}

export interface StorageConnection {
  id: string;
  provider: string;
  label: string;
  /** The connected account, where the provider names one. */
  account: string | null;
  /** A folder at home: the agent it is reached through. */
  agentId?: string;
  /** `full` also reads files PixelRoll did not create; `app` (or null, for keys) does not. */
  access: string | null;
  rootPath: string;
  mode: ConnectionMode;
  role: ConnectionRole;
  capBytes: number | null;
  priority: number;
  tier: ConnectionTier;
  healthScore: number;
  breaker: BreakerState;
  /** Why it is open: `auth` needs a person to reconnect it; `unavailable` comes back by itself. */
  breakerReason: "auth" | "unavailable" | null;
  latencyMs: number | null;
  checkedAt: string | null;
  /** What it shares a fate with; copies are spread across these. */
  failureDomain: { provider: string | null; location: string | null };
  quotaUsed: number | null;
  quotaTotal: number | null;
  /** What PixelRoll keeps on it, counted as it is written; null when that is not known. */
  usedBytes: number | null;
  /** Over 90% of its own limit or the provider's: new photos go elsewhere while something else can take them. */
  nearlyFull: boolean;
  state: ConnectionState;
  createdAt: string;
}

/** GET …/storage/connections/{con} */
export interface StorageConnectionDetail extends StorageConnection {
  /** Copies of photos it holds; it can be removed once there are none. */
  copies: number;
  /** While it is being emptied: how far that is. */
  drain: DrainProgress | null;
  /**
   * Files of deleted photos: they are kept in the folder `.photos/trash` for
   * `days` and then deleted there too. Until then they take up room.
   */
  trash: { days: number; files: number; bytes: number };
}

/** DELETE …/storage/connections/{con} */
export interface RemovedConnection {
  id: string;
  state: "removed";
  /**
   * Files of photos that were deleted for good and had not yet been deleted from
   * this storage. PixelRoll cannot delete them any more: they stay in its owner's
   * account, most of them in `.photos/trash`. Empty the trash before removing the
   * connection (`…/trash:empty`, and wait for `trash.files` to be 0) to leave none.
   */
  filesLeft: { files: number; bytes: number };
}

export interface FileIndexStatus {
  /** `waiting` before the first look; `listing` during a full listing, when the index may be incomplete. */
  state: "waiting" | "listing" | "ready";
  /** Files on the connection, as of the last complete listing and the changes since. */
  files: number | null;
  /** Files seen so far by the listing that is running. */
  seen: number;
  listedAt: string | null;
  /** When it was last known to match the provider. */
  currentAt: string | null;
  /** Why the last look failed; it is tried again. */
  error: string | null;
}

export interface ConnectionFile {
  kind: "file";
  /** What the provider knows it by. */
  ref: string;
  /** Path under the connection's root. */
  name: string;
  sizeBytes: number;
  checksum: string | null;
  checksumKind: string;
  modifiedAt: string | null;
}

/** GET …/storage/connections/{con}/files?prefix=: one folder's files and folders, by name. */
export interface ConnectionFiles {
  prefix: string;
  /** A folder's name is its whole path, with its last slash: the next `prefix`. */
  entries: (ConnectionFile | { kind: "folder"; name: string })[];
  cursor: string | null;
  index: FileIndexStatus;
}

export type TransferState = "queued" | "running" | "done" | "failed" | "canceled";

/** One file being copied or moved between two connections (`trf_…`). */
export interface StorageTransfer {
  id: string;
  kind: "copy" | "move" | "repair" | "rebalance" | "drain";
  state: TransferState;
  from: { connectionId: string; ref: string; name: string };
  to: { connectionId: string; name: string };
  sizeBytes: number;
  attempts: number;
  /** A code and what went wrong; also while it waits to be tried again. */
  error: string | null;
  /** How the copy was proven: by the destination's own checksum, or by reading it back. */
  verifiedBy: "provider" | "reading" | null;
  createdAt: string;
  finishedAt: string | null;
  nextTryAt: string | null;
}

/** POST …/storage/transfers: up to 100 files, each by the `ref` its connection's file list gives. */
export interface CreateTransfersInput {
  /** A move removes the file from the first connection once the copy is proven. */
  kind: "copy" | "move";
  fromConnectionId: string;
  toConnectionId: string;
  /** `name`: where to put it on the other connection; the same path when left out. */
  files: { ref: string; name?: string }[];
}

/** PATCH …/storage/connections/{con}: only what is to change. */
export interface UpdateConnectionInput {
  label?: string;
  role?: ConnectionRole;
  mode?: ConnectionMode;
  tier?: ConnectionTier;
  /** null for no limit. */
  capBytes?: number | null;
  /** 1 to 9; higher is preferred. */
  priority?: number;
  state?: "active" | "paused";
  failureDomain?: { provider?: string; location?: string | null };
  /** How long files of deleted photos are kept in its trash folder: 0 (not at all) to 90 days. */
  trashDays?: number;
}

export type ProbeKind = "auth" | "quota" | "latency" | "write";

/** One check of a connection, as stored (`prb_…`). */
export interface ConnectionProbe {
  id: string;
  kind: ProbeKind;
  ok: boolean;
  latencyMs: number;
  /** An AdapterErrorCode and what failed, in our words. */
  error: string | null;
  at: string;
}

/** POST …/storage/connections/{con}:probe */
export interface ConnectionProbeReport {
  connection: StorageConnection;
  ok: boolean;
  checksumKind: string;
  quota: {
    usedBytes: number | null;
    totalBytes: number | null;
    /** Who says so: the provider's own quota, or our ledger against the cap. */
    source: "provider" | "cap" | "none";
  };
  probes: ConnectionProbe[];
}

export interface StorageManifestField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface StorageProviderCapabilities {
  checksumKind: string;
  quotaApi: boolean;
  objectLock: boolean;
  presign: boolean;
  uploadSession: boolean;
  delta: boolean;
  maxPartBytes: number | null;
  /** It may be off for days: its copies are relied on for this many without an answer. */
  awayDays?: number;
  rateLimitHint: { requestsPerSecond: number; concurrency: number };
}

/** A service that speaks a provider's protocol, with its endpoint filled in. */
export interface StorageProviderPreset {
  id: string;
  label: string;
  /** The provider's address field; `{name}` is filled from `variables` or a field; null when only the owner knows it. */
  endpoint: string | null;
  /** For S3: the signing region. Empty elsewhere. */
  region: string;
  variables: { key: string; label: string; placeholder: string }[];
  notes: string;
  /** The largest file it takes from PixelRoll. Only where that is low enough to matter to somebody with videos. */
  maxFileBytes?: number;
}

/** GET …/storage/providers */
export interface StorageProviderManifest {
  id: string;
  displayName: string;
  /** keys: fields typed into the console; oauth: a consent redirect; agent: a folder of a home agent (`agentId`, `folder`). */
  connect: "keys" | "oauth" | "agent";
  fields: StorageManifestField[];
  capabilities: StorageProviderCapabilities;
  presets: StorageProviderPreset[];
  /** What an oauth connect can ask for; the first is the default. Empty for keys. */
  access: { id: string; label: string; notes: string; available?: boolean }[];
  notes: string;
  /** As in a preset, for a provider without any. */
  maxFileBytes?: number;
  /**
   * Whether an oauth provider can be signed in to here: false until this
   * deployment's owner has registered an app with it. An `access` entry says it
   * for itself, as some providers want an app for each. Left out when it is not
   * known, and for providers that need no app; then the sign-in itself tells.
   */
  available?: boolean;
}

/**
 * POST /v1/internal/storage-oauth/available on integrations-worker: for each
 * oauth provider the access levels that can be signed in to. Which setting is
 * missing is not said.
 */
export type OAuthAvailability = Record<string, string[]>;

export interface PhotoAsset {
  id: string;
  libraryId: string;
  ownerId: string;
  kind: AssetKind;
  mime: string;
  sizeBytes: number;
  /** SHA-1 of the original as it is stored, in hex: how a phone knows a photo it has. Of an encrypted photo that is the encrypted file's. */
  checksum: string;
  originalName: string | null;
  takenAt: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  favourite: boolean;
  archived: boolean;
  /** hidden: the moving half of a live photo, or the picture of an edited one. */
  visibility: "timeline" | "archive" | "hidden" | "locked";
  trashedAt: string | null;
  replicaState: ReplicaState;
  /** "2 of 2"; `reason` (a RepairReason) says why there are fewer than wanted. */
  copies: { verified: number; wanted: number; reason?: RepairReason; /** Until when its provider refuses to delete one of them (Object Lock). */ lockedUntil?: string; /** Kept as shards, any `needed` of which give the photo back; together they count as one copy. */ shards?: { held: number; wanted: number; needed: number } };
  createdAt: string;
  /** pending: being made; ready; icon: there is none to make, so the thumbnail route answers with an icon. */
  thumbnail: "pending" | "ready" | "icon";
  /** A video plays from an H.264 preview, or from the original; both at …/playback. */
  playback: "preview" | "original" | null;
  /** A live or motion photo: its video is at …/motion. */
  motion: boolean;
  /** Its files are encrypted: they and `metadata` are for the app that has the library's key. */
  encrypted?: { keyId: string; fileId: string; plainBytes: number; metadata: string | null };
  /** Photos shown as one, and the one that stands for them. */
  stack: { id: string; primaryAssetId: string; count: number } | null;
  /**
   * It was edited: its thumbnail, its preview, …/full, `width` and `height` are of the picture that was made;
   * …/original and what is said of the file are the original's. Only told to the people whose library it is in:
   * for anyone else the picture is the file.
   */
  edit?: { revision: number; updatedAt: string; mime: string; sizeBytes: number };
}

/** GET …/photos/assets/{ast}/edit; null for a photo that was not edited. */
export interface SavedPhotoEdit {
  /** See photo-edits.ts. */
  edit: Record<string, unknown>;
  /** The next edit says which it goes on from. */
  revision: number;
  updatedAt: string;
  updatedBy: string;
  picture: { mime: string; sizeBytes: number; width: number | null; height: number | null; checksum: string };
}
/**
 * PUT …/photos/assets/{ast}/edit: the body is the picture, `x-pixelroll-edit`
 * the edit as base64url of its JSON, and `x-pixelroll-edit-revision` that of the
 * edit it goes on from. 409 `conflict` when there is another by now.
 * DELETE …/edit?revision= takes it back.
 */
export interface EditedPhoto {
  asset: PhotoAsset;
  edit: SavedPhotoEdit | null;
}

/** POST …/photos/libraries/{lib}/assets */
export interface UploadedAsset {
  asset: PhotoAsset;
  duplicate: boolean;
  failed?: { connectionId: string; error: string }[];
  /** Of a photo whose file was replaced: old files that cannot be deleted yet. */
  filesLocked?: LockedFiles;
  /** Of a replaced file: it was on the person's storage before it was a photo, and is still there. */
  filesLeft?: number;
}

/**
 * POST …/photos/assets:delete {assetIds, deleteFilesNow?}; `trash:empty` takes
 * `deleteFilesNow` too, and replacing a file has it in the query.
 *
 * Without it the photo's own files stay in `.photos/trash` on each storage for
 * that connection's days. With it PixelRoll deletes them from every storage as
 * soon as it answers, and cannot bring them back.
 *
 * What the storage service itself keeps is not in PixelRoll's hands: Dropbox,
 * OneDrive, Box, pCloud and some WebDAV servers have a bin of their own, and a
 * bucket with versions (every one with Object Lock) keeps the old version. To be
 * rid of a file there too, its owner empties that bin or removes the version.
 */
export interface DeletePhotosInput {
  assetIds: string[];
  deleteFilesNow?: boolean;
}

/** Files under Object Lock: their provider deletes them for nobody before `until`, the last of them. They go then. */
export interface LockedFiles {
  files: number;
  until: string;
}

/** POST …/photos/libraries/{lib}/uploads: a file too large for one request. */
export interface NewUpload {
  filename: string;
  /** Its media type; the name decides when it is empty. */
  type?: string;
  sizeBytes: number;
  /** SHA-1 in hex. With it, a file that is there already is not sent, and an upload that was cut off goes on. */
  checksum?: string;
  takenAt?: string;
  folder?: string;
  favourite?: boolean;
  deviceId?: string;
  deviceAssetId?: string;
  /** For a live photo's still: the asset id of its video. */
  liveVideoId?: string;
}

export type UploadState = "open" | "checking" | "done" | "failed" | "cancelled";

/** GET …/photos/uploads/{ups} */
export interface PhotoUpload {
  id: string;
  libraryId: string;
  filename: string | null;
  /** `checking`: every byte is there, and the file is being proven. Ask again. */
  state: UploadState;
  sizeBytes: number;
  checksum: string | null;
  /** Every part holds this many bytes, but the last. */
  partBytes: number;
  /** Bytes on the person's storage from the start, without a gap. */
  receivedBytes: number;
  /** The numbers (from 1) of the parts that are there, where they may come in any order. */
  parts: number[] | null;
  /** The bytes can go straight to the storage; ask for `links`. */
  direct: boolean;
  /** Through PixelRoll, how much to send in one request, from `receivedBytes` on. */
  sendBytes: number;
  createdAt: string;
  expiresAt: string;
  error: { code: string; message: string } | null;
  /** Once it is done: the photo it became, or the one that was there. */
  asset: PhotoAsset | null;
  duplicate: boolean;
}

/**
 * POST …/photos/camera-folders: a folder on a connection that a phone's camera
 * upload fills. Files in it too large for the Immich app become photos in the
 * library. For owners and admins of the workspace.
 */
export interface NewCameraFolder {
  connectionId: string;
  /** Its path as the connection's files are listed, such as `Pictures/Camera Roll`. */
  folder: string;
  libraryId: string;
}

export interface CameraFolder extends NewCameraFolder {
  id: string;
  /** `stopped`: whoever set it up may no longer do so; `reason` says what is missing. */
  state: "on" | "stopped";
  reason: "library_forbidden" | "library_encrypted" | "not_a_manager" | "connection_removed" | null;
  checkedAt: string | null;
  createdAt: string;
}

/** An upload to go on with, or the photo that is that same file already. */
export type StartedUpload = { duplicate: false; upload: PhotoUpload } | { duplicate: true; asset: PhotoAsset };

/** POST …/photos/uploads/{ups}/links. Each address is a secret: it writes this file, and needs no sign-in. */
export type UploadLinks =
  /** PUT each part to its own address, in any order. */
  | { kind: "parts"; parts: { n: number; url: string }[]; expiresAt: number }
  /** PUT the file to one address in order, `sendBytes` at a time, each with `Content-Range: bytes from-to/size`. */
  | { kind: "session"; url: string; sendBytes: number };

/** One copy of an original. */
export interface PhotoReplica {
  connectionId: string;
  /** `suspect` and `missing`: the last check did not find it whole. `draining`: about to leave this connection. */
  state: "pending" | "ok" | "suspect" | "missing" | "draining";
  /** When it was last seen to be whole. */
  verifiedAt: string | null;
  sizeBytes: number;
}

/** GET …/photos/assets/{ast} */
export interface PhotoAssetDetail extends PhotoAsset {
  details: {
    make?: string;
    model?: string;
    lensModel?: string;
    software?: string;
    fNumber?: number;
    exposureTime?: string;
    iso?: number;
    focalLength?: number;
    focalLength35?: number;
    orientation?: number;
    title?: string;
    description?: string;
    keywords?: string[];
    rating?: number;
    projectionType?: string;
    fps?: number;
    videoCodec?: string;
    audioCodec?: string;
    /** The camera's wall clock, "YYYY-MM-DDTHH:MM:SS". */
    localTime: string | null;
    /** "+05:30" */
    timeZone: string | null;
    place: { lat: number; lon: number; altitude: number | null; city: string | null; state: string | null; country: string | null } | null;
    /** The asker's own. */
    tags: { id: string; name: string }[];
    /** The folder it came from. */
    folder: string | null;
    /** What a person changed by hand, over what the file says. */
    edited: string[];
    motionAssetId: string | null;
    /** Why there is an icon in place of a thumbnail. */
    iconReason: string | null;
    /**
     * Where the original is kept, oldest copy first. Null for someone who sees
     * the photo only through an album or a partner: it is the library's business.
     */
    replicas: PhotoReplica[] | null;
  };
}

/** An album as the person asking sees it. */
export interface PhotoAlbum {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  role: "owner" | "editor" | "viewer";
  /** With anyone in the workspace. */
  shared: boolean;
  assetCount: number;
  /** The one its owner chose, or the newest photo. */
  coverAssetId: string | null;
  /** When its first and last photos were taken. */
  from: string | null;
  to: string | null;
  /** Likes and comments are on. */
  activity: boolean;
  order: "asc" | "desc";
  createdAt: string;
  updatedAt: string;
  /** With one album, not in a list. The owner is not among them. */
  members?: AlbumMember[];
}

export interface AlbumMember {
  userId: string;
  role: "editor" | "viewer";
  since: string;
}

/** A like or a comment on an album, or on one photo in it. */
export interface PhotoActivity {
  id: string;
  albumId: string;
  assetId: string | null;
  userId: string;
  kind: "like" | "comment";
  text: string | null;
  createdAt: string;
}

/** GET …/photos/partners */
export interface PhotoPartners {
  /** People who see my photos. */
  sharedWith: { userId: string; since: string }[];
  /** People whose photos I see, and whether they are among mine in the timeline. */
  sharedBy: { userId: string; inTimeline: boolean; since: string }[];
}

/** A link to an album or to some photos, as the person who made it sees it. */
export interface SharedLink {
  id: string;
  kind: "album" | "individual";
  albumId: string | null;
  /** Photos in a link to single photos; null in lists and for an album. */
  assetCount: number | null;
  description: string | null;
  hasPassword: boolean;
  allowUpload: boolean;
  allowDownload: boolean;
  /**
   * Visitors see names and dates, and get files that say where and with what they
   * were taken. Off, they get only pictures and videos PixelRoll made, which say
   * none of that: no downloads, and a video plays only if a preview was made.
   * An asset's id still tells when it was uploaded, so don't promise that a link
   * hides when a photo was taken.
   */
  showMetadata: boolean;
  /** Photos visitors have added. */
  uploads: number;
  expiresAt: string | null;
  expired: boolean;
  createdAt: string;
  /** A link to single photos, asked for with `?assets=true`: which they are. */
  assetIds?: string[];
  /** Only in the answer that makes or renews the link: it is not kept. */
  key?: string;
}

/** GET /v1/public/photos/shares/{key}: what a visitor sees first. */
export interface SharedView {
  kind: "album" | "individual";
  title: string | null;
  description: string | null;
  assetCount: number;
  coverAssetId: string | null;
  allowUpload: boolean;
  allowDownload: boolean;
  showMetadata: boolean;
  expiresAt: string | null;
}

export interface SharedAsset {
  id: string;
  kind: AssetKind;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  thumbnail: PhotoAsset["thumbnail"];
  playback: PhotoAsset["playback"];
  motion: boolean;
  /** Where downloads are allowed. */
  mime?: string;
  sizeBytes?: number;
  /** Where the link shows them. */
  name?: string | null;
  takenAt?: string;
}

/** What stands in a file's address in place of the pass (`?ticket=`). Both are null where the link has no password. */
export interface SharedFileTicket {
  ticket: string | null;
  /** From then on the address needs a new one; what is loading by then goes on. */
  expiresAt: string | null;
}

export type SharedPart = "thumbnail" | "preview" | "original" | "playback" | "motion";

/** POST /v1/public/photos/shares/{key}:tickets */
export interface SharedTickets {
  files: ({ assetId: string; part: SharedPart } & SharedFileTicket)[];
  archives: ({ n: number } & SharedFileTicket)[];
  /** Not in the link, or not to be downloaded from it. */
  refused: { assetId: string; part: SharedPart }[];
}

/** A person's tag; its name is its whole path, "Places/Nepal". */
export interface PhotoTag {
  id: string;
  name: string;
  color: string | null;
  createdAt: string;
}

export interface PhotoStack {
  id: string;
  primaryAssetId: string;
  /** The one that stands for them first. */
  assets: PhotoAsset[];
}

/** What was photographed on this day in a year past. */
export interface PhotoMemory {
  /** YYYY-MM-DD */
  day: string;
  saved: boolean;
  seen: boolean;
  assets: PhotoAsset[];
}

/** What can go from somebody's own photos (PXF-5; the rules are in photo-tidy.ts). Nothing goes by itself. */
export interface PhotoCleanup {
  /** The same file in several of their libraries. `best` stays. */
  copies: { best: PhotoAsset; others: PhotoAsset[] }[];
  /** Older than 30 days, the newest first. */
  screenshots: PhotoAsset[];
  /** How many there are to look through; there can be more than are in this answer. */
  count: number;
}

/** Days away from home with enough photos, that nobody has answered for yet. */
export interface PhotoTrip {
  /** YYYY-MM-DD, by the clocks where it was. */
  firstDay: string;
  lastDay: string;
  town: string | null;
  /** Of two letters each: one, or the two with most photos. */
  countries: string[];
  count: number;
  cover: PhotoAsset;
}
export interface PhotoTripDetail extends PhotoTrip {
  /** Every photo of it, the newest first. */
  assetIds: string[];
  /** The first of them, up to 1,000. */
  assets: PhotoAsset[];
  /** Taken on those days, and nobody knows where. */
  maybe: PhotoAsset[];
}

export interface MapMarker {
  assetId: string;
  lat: number;
  lon: number;
  city: string | null;
  state: string | null;
  /** ISO 3166-1 alpha-2 */
  country: string | null;
}

export interface MapCluster {
  count: number;
  lat: number;
  lon: number;
  coverAssetId: string;
}

export interface PhotoPlace {
  country: string;
  countryName: string;
  state: string | null;
  city: string | null;
  count: number;
  coverAssetId: string;
}

export interface PhotoCount {
  total: number;
  images: number;
  videos: number;
  bytes: number;
}

/** GET …/photos/statistics */
export interface PhotosStats {
  timeline: PhotoCount;
  archive: PhotoCount;
  trash: PhotoCount;
  favourites: number;
  albums: { owned: number; sharedWithMe: number };
}

export interface FolderView {
  path: string;
  folders: { name: string; path: string; count: number }[];
  assets: PhotoAsset[];
}

/** POST …/photos/search. Everything given must hold. */
export interface PhotoSearch {
  /** Words that must each be in the name, title, description, camera, place or tags. */
  query?: string;
  filename?: string;
  libraryId?: string;
  kinds?: AssetKind[];
  takenAfter?: string;
  takenBefore?: string;
  addedAfter?: string;
  addedBefore?: string;
  make?: string;
  model?: string;
  lensModel?: string;
  city?: string;
  state?: string;
  /** ISO 3166-1 alpha-2 */
  country?: string;
  /** This tag, or one under it. */
  tag?: string;
  /** Everyone of these is in it: ids of people (AI), in your own libraries. */
  personIds?: string[];
  /** Words a connected model read in the picture itself. */
  textInPhoto?: string;
  folder?: string;
  /** At least so many stars. */
  rating?: number;
  favourite?: boolean;
  hasPlace?: boolean;
  notInAlbum?: boolean;
  /** Default: timeline. */
  visibility?: "timeline" | "archive" | "locked";
  /** In the trash: of libraries this person may change, and their own photos in any. */
  trashed?: boolean;
  /** Only this person's own photos that are in a library they are no longer in. */
  leftBehind?: boolean;
  /** One photo for each stack. */
  collapseStacks?: boolean;
  order?: "asc" | "desc";
  by?: "takenAt" | "addedAt";
  limit?: number;
  cursor?: string;
}

/** POST …/photos/assets:update */
export interface AssetUpdate {
  favourite?: boolean;
  visibility?: "timeline" | "archive" | "locked";
  /** ISO time with its offset: when, on the clock where it was taken. */
  takenAt?: string;
  place?: { lat: number; lon: number } | null;
  title?: string | null;
  description?: string | null;
  rating?: number | null;
}

/** POST …/photos/downloads:plan: the archives to ask for, one after another. */
export interface DownloadPlan {
  archives: { count: number; sizeBytes: number; assetIds: string[] }[];
}

/** One thing that changed, as this person sees it now. A delete: gone, or no longer theirs to see. */
export type PhotoChange = { at: string } & (
  | { kind: "asset"; id: string; op: "upsert"; asset: PhotoAsset }
  /** With `detail`: the library it was in, and whether it is deleted for good or only no longer this person's to see. */
  | { kind: "asset"; id: string; op: "delete"; libraryId?: string | null; gone?: boolean }
  /** An album new to a device: its photos are at …/albums/{id}/assets. */
  | { kind: "album"; id: string; op: "upsert"; album: PhotoAlbum; joined?: boolean }
  /** With `detail`: someone else is no longer in the album. */
  | { kind: "album_member"; albumId: string; userId: string; op: "delete" }
  | { kind: "album"; id: string; op: "delete" }
  /** The album shows this photo, or no longer does: taken out, trashed or locked. */
  | { kind: "album_asset"; albumId: string; assetId: string; op: "upsert"; asset: PhotoAsset }
  | { kind: "album_asset"; albumId: string; assetId: string; op: "delete" }
  | { kind: "activity"; albumId: string; id: string; op: "upsert"; activity: PhotoActivity }
  | { kind: "activity"; albumId: string; id: string; op: "delete" }
  /** A library new to a device: its photos are at …/search with its libraryId. */
  | { kind: "library"; id: string; op: "upsert"; role: LibraryMember["role"] }
  /** `favourite` and `stack` of its photos, where they are still seen another way, are no longer this person's to see. */
  | { kind: "library"; id: string; op: "delete" }
  /** `inTimeline` only to the one who sees the other's photos. */
  | { kind: "partner"; sharerId: string; sharedWithId: string; op: "upsert"; inTimeline?: boolean }
  | { kind: "partner"; sharerId: string; sharedWithId: string; op: "delete" }
  | { kind: "tag"; id: string; op: "upsert"; tag: PhotoTag }
  | { kind: "tag"; id: string; op: "delete" }
  | { kind: "stack"; id: string; op: "upsert"; primaryAssetId: string; assetIds: string[] }
  | { kind: "stack"; id: string; op: "delete" }
  | { kind: "memory"; day: string; op: "upsert"; saved: boolean; hidden: boolean; seen: boolean }
  | { kind: "shared_link"; id: string; op: "upsert"; link: SharedLink }
  | { kind: "shared_link"; id: string; op: "delete" }
);

/** GET …/photos/changes */
export interface PhotoChanges {
  changes: PhotoChange[];
  /** Pass it as `since` next, and acknowledge it once these are kept. */
  cursor: string;
  more: boolean;
  /** Read everything again from its own routes, then follow from `cursor`. */
  reset: boolean;
}

/** GET …/photos/jobs */
export interface PhotosJobs {
  pipeline: { pending: number; running: number; failed: number };
  /** Videos too large for PixelRoll to make a thumbnail of by itself: `waiting` until a home agent takes them up. */
  largeVideos: { waiting: number; running: number; failed: number };
  /** The latest 100 that failed. */
  failures: { assetId: string; libraryId: string; originalName: string | null; reason: string; attempts: number; at: string }[];
}

/**
 * POST /v1/internal/tenants/{ten}/media-jobs:claim (between Workers): a video for
 * an agent with ffmpeg. The lease goes with every later call; `:extend` it while
 * at work.
 */
export interface MediaJob {
  assetId: string;
  lease: string;
  leaseUntil: string;
  mime: string;
  sizeBytes: number;
  /** SHA-1 in hex, to know a file that was fetched before. */
  checksum: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** `still` is needed: a frame. `playback` is welcome: H.264 in an MP4, of at most `maxPlaybackBytes`. */
  wants: ("still" | "playback")[];
  maxPlaybackBytes: number;
}

/**
 * POST …/photos/assets:prove {assetIds}, up to 20: whether each is stored as its
 * rules ask, now. The rules are read as they are, and each copy is asked for at
 * its provider. Before the file it was made from is deleted. It changes nothing,
 * and is as old as its question: never keep it. A photo that is not there, or
 * that the asker may not know this of, is not in the answer.
 */
export interface PhotoProof {
  assetId: string;
  proven: boolean;
  /** When it was asked. Whatever happened since is not in it. */
  at: string;
  /**
   * `unreachable`: a provider did not answer in time, so nothing is known.
   * `unchecked`: one has no checksum of it that is as it was, and the file is too
   * large to be read for this.
   */
  why?: "trashed" | "encrypted" | "copies_missing" | "unchecked" | "unreachable";
  copies?: { good: number; wanted: number };
  libraryId?: string;
  sizeBytes?: number;
  /** SHA-1 of the file. */
  checksum?: string;
}

/** POST …/photos/assets:inspect: what the pipeline would make of a file; nothing is stored. */
export interface InspectedFile {
  type: string;
  sizeBytes: number;
  metadata: Record<string, unknown> | null;
  thumbnail: "ready" | "icon";
  reason: string | null;
  playback: "preview" | "original" | null;
  /** `says`: what a made file still tells of where, when and with what it was taken. It should be nothing. */
  made: { kind: string; mime: string; width: number; height: number; sizeBytes: number; says: string[] }[];
  thumbnailData: string | null;
}

export interface TimelineBucket {
  /** YYYY-MM */
  bucket: string;
  count: number;
  /** With `covers=true`: the photo that stands for the month, a favourite if there is one; null while none has a picture. */
  coverAssetId?: string | null;
}

export type PhotosErrorCode =
  | "not_drained"
  /** This library takes only files that were encrypted with its key. */
  | "encryption_required"
  /** Not for photos that are encrypted: it needs to read them. */
  | "encrypted"
  | "library_not_empty"
  | "locked"
  | "confirmation_required"
  | "quota_exceeded"
  | "connection_tripped"
  | "policy_invalid"
  | "under_replicated"
  | "hostname_taken"
  | "tenant_not_found"
  | "asset_not_found"
  | "album_forbidden"
  | "library_forbidden"
  | "share_expired"
  | "share_password_required"
  | "share_password_wrong"
  | "share_forbidden"
  | "conflict"
  | "feature_off"
  | "scope_insufficient"
  | "credential_in_use"
  | "provider_unavailable"
  | "provider_rate_limited";
