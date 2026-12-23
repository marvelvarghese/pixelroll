// The adapter contract every storage provider implements (storage-hub design
// §1; grand design §1.3). Adapters move bytes; they never decide placement and
// never persist credentials (integrations custody mints them per call).
//
// Two names for one file: `path` is what the provider needs to reach it again
// (an object key, a Drive file id) and is opaque to callers; `name` is where
// the file sits under the connection's root, for people.

import type { ResumableUploads } from "./resumable.js";

export type ChecksumKind = "md5" | "etag" | "sha256" | "sha1" | "content_hash" | "quickxor";

export interface StoredObject {
  /** Provider path or id the bytes were written under. */
  path: string;
  /** The provider's own checksum of the bytes, as it reports it. */
  providerChecksum: string | null;
  checksumKind: ChecksumKind;
  sizeBytes: number;
  /** SHA-256 we stored beside the object at write time, where the provider keeps metadata (PXH-B). */
  sha256?: string | null;
  /** Epoch ms. */
  modifiedAt?: number | null;
  /** SHA-1 the provider worked out itself, where it reports one beside its main checksum. */
  sha1?: string | null;
  /** The adapter itself proved the provider holds these bytes (a multipart ETag it could recompute). */
  verified?: boolean;
}

export interface FileEntry extends StoredObject {
  /** Path under the connection's root, `/`-separated. */
  name: string;
}

export interface ListPage {
  entries: FileEntry[];
  /** Pass back to get the next page; null on the last one. */
  cursor: string | null;
}

export interface ListOptions {
  /** Only names that start with this. */
  prefix?: string;
  cursor?: string | null;
  /** Entries per page; providers may return fewer, even none, with a cursor, and Dropbox a few more. */
  limit?: number;
}

/** What is gone: a file by its `path`, or, where paths are paths, everything whose path starts with `pathPrefix` (a removed folder). */
export type Removed = { path: string } | { pathPrefix: string };

export interface ChangePage {
  changed: FileEntry[];
  removed: Removed[];
  /** Where to go on from; safe to store and use much later. */
  cursor: string;
  /** More changes are waiting now. */
  more: boolean;
}

export interface Quota {
  usedBytes: number | null;
  /** Null when the provider has no limit or does not say. */
  totalBytes: number | null;
}

/** Bytes `offset`…`offset + length - 1`; to the end when `length` is left out. */
export interface ByteRange {
  offset: number;
  length?: number;
}

export interface GetOptions {
  range?: ByteRange;
}

/**
 * A file written in parts, in order. Every part but the last holds exactly
 * `partBytes`; `complete` publishes the file, `abort` drops what was sent.
 */
export interface UploadSession {
  readonly partBytes: number;
  write(part: Uint8Array): Promise<void>;
  complete(): Promise<StoredObject>;
  abort(): Promise<void>;
}

export interface UploadOptions {
  sizeBytes: number;
  contentType: string;
  /** Kept beside the object where the provider stores metadata, when the caller already knows it. */
  sha256?: string;
  /** Where to write until the file is whole, for storage that needs a second name; the caller clears it away if this is cut off. */
  scratch?: string;
  /** As for `put`. */
  exclusive?: boolean;
}

export interface PutOptions {
  /**
   * Only if nothing has this name: otherwise it fails with `conflict` and leaves
   * what is there. For names a person chose, which others use too. Some storage
   * cannot be told so, or does not listen (docs/architecture.md), so whoever asks
   * for it looks just before as well.
   */
  exclusive?: boolean;
}

export interface PresignOptions {
  method: "GET" | "PUT";
  /** Seconds, 1 to 604,800 (7 days). */
  expiresIn: number;
}

/** What a provider can do; the manifest shows it and the governor starts from its hint. */
export interface AdapterCapabilities {
  checksumKind: ChecksumKind;
  /** The provider reports used and total bytes. */
  quotaApi: boolean;
  objectLock: boolean;
  presign: boolean;
  uploadSession: boolean;
  /** The provider reports what changed since a cursor. */
  delta: boolean;
  /** Largest single part of an upload session. */
  maxPartBytes: number | null;
  /** It is somebody's own computer, which may be off: its copies are relied on for this many days without an answer. */
  awayDays?: number;
  /** A starting value only: real limits are learned per connection (PXH-C). */
  rateLimitHint: { requestsPerSecond: number; concurrency: number };
}

/** governance: an account with a special permission can still take it off. compliance: nobody can, the account's owner included, until it ends. */
export type LockMode = "governance" | "compliance";

/**
 * Object Lock: a file its provider will not delete before a date, whoever asks.
 * A lock is on a version of a file. Deleting or writing over the name still
 * "works" and hides that version, which `recover` brings back.
 */
export interface ObjectLock {
  /** Is it switched on for this bucket? That is done when a bucket is made. */
  enabled(): Promise<boolean>;
  /** Until when the file is held, as the provider says it; null when it is not. */
  get(path: string): Promise<{ until: number; mode: LockMode } | null>;
  /** Holds it until then at least, and returns what `get` now says. Cannot be shortened. */
  set(path: string, until: number, mode: LockMode): Promise<{ until: number; mode: LockMode }>;
  /** Makes the version with this checksum the file again. False when there is no such version; with `deletedOnly`, also when another file was written over it. */
  recover(path: string, providerChecksum: string, opts?: { deletedOnly?: boolean }): Promise<boolean>;
}

export interface StorageAdapter {
  /** Manifest id, e.g. "s3-compatible", "google-drive". */
  readonly provider: string;
  /** Connection label, for logs and the replica row. */
  readonly label: string;
  readonly capabilities: AdapterCapabilities;
  put(key: string, body: Uint8Array, contentType: string, opts?: PutOptions): Promise<StoredObject>;
  /** Null when the object does not exist. With a range, the body is exactly those bytes. */
  get(path: string, opts?: GetOptions): Promise<Response | null>;
  head(path: string): Promise<StoredObject | null>;
  /** The file that `put` wrote, or would replace, under this key; null when the name is free. */
  find(key: string): Promise<StoredObject | null>;
  /** Deleting what is not there is not an error. */
  delete(path: string): Promise<void>;
  /** Replaces the bytes at an existing path (repair, and the scrub drill). */
  overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject>;
  /**
   * Gives a file another key on the same connection (the trash), without its
   * bytes coming here. Null when it is not there. Where a file is known by an
   * id, its path stays the same, and `find` need not know the new key. A file
   * the provider cannot move fails with `invalid`, and is where it was. Stopped
   * half way it may be in both places, and can be done again.
   */
  move(path: string, key: string): Promise<StoredObject | null>;
  /** Files only, recursively, in no promised order. */
  list(opts?: ListOptions): Promise<ListPage>;
  /** Null when the provider does not report one. */
  quota(): Promise<Quota | null>;
  /** With `capabilities.uploadSession`: files too big for one `put`. */
  startUpload?(key: string, opts: UploadOptions): Promise<UploadSession>;
  /**
   * With `capabilities.delta`: what changed since a cursor. Called with null it
   * returns no changes, only the cursor for "from now on"; take it before a
   * full listing, so nothing written meanwhile is missed. A cursor the provider
   * no longer knows fails with `cursor_expired`: list everything again.
   */
  changes?(cursor: string | null): Promise<ChangePage>;
  /** Uploads that go on over many calls, for files too large for one. */
  readonly resumable?: ResumableUploads;
  /** With `capabilities.objectLock`. */
  lock?: ObjectLock;
  /** With `capabilities.presign`: a URL that needs no credential. `path` is as `put` returns it. */
  presign?(path: string, opts: PresignOptions): Promise<string>;
}

/** Why a provider call failed, in the terms the governor and the API act on. */
export type AdapterErrorCode = "auth" | "scope" | "throttled" | "quota" | "not_found" | "conflict" | "unavailable" | "invalid" | "cursor_expired";

export function codeForStatus(status: number): AdapterErrorCode {
  if (status === 401) return "auth";
  if (status === 403) return "scope";
  if (status === 404 || status === 410) return "not_found";
  if (status === 409 || status === 412) return "conflict";
  if (status === 429) return "throttled";
  if (status === 507) return "quota";
  if (status === 408 || status >= 500 || status === 0) return "unavailable";
  return "invalid";
}

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  /** From Retry-After, when the provider sent one. */
  readonly retryAfterMs: number | null;

  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
    opts: { code?: AdapterErrorCode; retryAfterMs?: number | null } = {},
  ) {
    super(`${provider}: ${message}`);
    this.name = "AdapterError";
    this.code = opts.code ?? codeForStatus(status);
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export const defaultFetch: FetchFn = (input, init) => fetch(input, init);

export const nameTaken = (provider: string): AdapterError => new AdapterError(provider, 412, "another file has that name", { code: "conflict" });
