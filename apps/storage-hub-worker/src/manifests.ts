// Storage provider manifests (design §4: "storage and AI providers become
// manifests"). What a provider is, how it connects, what it guarantees. The
// console builds its "Add connection" form from these; storage-hub builds an
// adapter from a manifest plus a credential minted from custody.
import type { StorageProviderManifest } from "@saas/contracts/photos";
import { DRIVE_CAPABILITIES, S3_CAPABILITIES, S3_PRESETS } from "@saas/storage-adapters";

export interface StorageManifest extends StorageProviderManifest {
  id: "s3-compatible" | "google-drive";
}

export const MANIFESTS: StorageManifest[] = [
  {
    id: "s3-compatible",
    displayName: "S3-compatible bucket",
    connect: "keys",
    fields: [
      { key: "endpoint", label: "Endpoint", secret: false, required: true, placeholder: "https://s3.example.com" },
      { key: "bucket", label: "Bucket", secret: false, required: true },
      { key: "region", label: "Region", secret: false, required: false, placeholder: "auto" },
      { key: "accessKeyId", label: "Access key ID", secret: true, required: true },
      { key: "secretAccessKey", label: "Secret access key", secret: true, required: true },
    ],
    capabilities: S3_CAPABILITIES,
    presets: S3_PRESETS.map(({ id, label, endpoint, region, variables, notes }) => ({ id, label, endpoint, region, variables, notes })),
    notes: "Path-style requests signed with SigV4. Use a key scoped to this one bucket. S3 reports no quota: set a cap to have one.",
  },
  {
    id: "google-drive",
    displayName: "Google Drive",
    connect: "oauth",
    fields: [],
    capabilities: DRIVE_CAPABILITIES,
    presets: [],
    notes: "Asks for the drive.file scope only: PixelRoll sees the files it creates, nothing else in the Drive.",
  },
];

export function manifest(id: string): StorageManifest | null {
  return MANIFESTS.find((m) => m.id === id) ?? null;
}
