// Storage provider manifests (design §4: "storage and AI providers become
// manifests"). What a provider is, how it connects, what it guarantees. The
// console builds its "Add connection" form from these; storage-hub builds an
// adapter from a manifest plus a credential minted from custody.

export interface ManifestField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
}

export interface StorageManifest {
  id: "s3-compatible" | "google-drive";
  displayName: string;
  /** keys: fields typed into the console; oauth: a consent redirect. */
  connect: "keys" | "oauth";
  fields: ManifestField[];
  checksumKind: "etag" | "md5";
  /** Can the provider report its own quota? */
  reportsQuota: boolean;
  /** Failure-domain defaults, for spread (design §1.4). */
  failureDomain: { provider: string };
  notes: string;
}

export const MANIFESTS: StorageManifest[] = [
  {
    id: "s3-compatible",
    displayName: "S3-compatible bucket (R2, S3, B2, MinIO)",
    connect: "keys",
    fields: [
      { key: "endpoint", label: "Endpoint", secret: false, required: true, placeholder: "https://<account>.r2.cloudflarestorage.com" },
      { key: "bucket", label: "Bucket", secret: false, required: true },
      { key: "region", label: "Region", secret: false, required: false, placeholder: "auto" },
      { key: "accessKeyId", label: "Access key ID", secret: true, required: true },
      { key: "secretAccessKey", label: "Secret access key", secret: true, required: true },
    ],
    checksumKind: "etag",
    reportsQuota: false,
    failureDomain: { provider: "s3" },
    notes: "Path-style requests signed with SigV4. Use a key scoped to this one bucket.",
  },
  {
    id: "google-drive",
    displayName: "Google Drive",
    connect: "oauth",
    fields: [],
    checksumKind: "md5",
    reportsQuota: true,
    failureDomain: { provider: "google" },
    notes: "Asks for the drive.file scope only: PixelRoll sees the files it creates, nothing else in the Drive.",
  },
];

export function manifest(id: string): StorageManifest | null {
  return MANIFESTS.find((m) => m.id === id) ?? null;
}
