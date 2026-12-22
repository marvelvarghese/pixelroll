// The adapter contract every storage provider implements (design §1.3).
// Adapters move bytes; they never decide placement and never persist
// credentials (design §4: integrations custody mints them per call).

export interface StoredObject {
  /** Provider path or id the bytes were written under. */
  path: string;
  /** The provider's own checksum of the bytes, as it reports it. */
  providerChecksum: string | null;
  checksumKind: "md5" | "etag" | "sha256" | "content_hash" | "quickxor";
  sizeBytes: number;
}

export interface StorageAdapter {
  /** Manifest id, e.g. "s3-compatible", "google-drive". */
  readonly provider: string;
  /** Connection label, for logs and the replica row. */
  readonly label: string;
  put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject>;
  /** Returns null when the object does not exist. */
  get(path: string): Promise<Response | null>;
  head(path: string): Promise<StoredObject | null>;
  delete(path: string): Promise<void>;
  /** Replaces the bytes at an existing path (repair, and the scrub drill). */
  overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject>;
}

export class AdapterError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    message: string,
  ) {
    super(`${provider}: ${message}`);
  }
}
