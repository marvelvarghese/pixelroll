/**
 * The storage services the landing page names, in plain text: what the
 * console's picker offers (apps/storage-hub-worker/src/manifests.ts and the
 * presets of packages/storage-adapters). Being
 * named says that PixelRoll works with a service, not that it was tried on a
 * real account or that its owner knows of us. This is the one place: take a
 * name out here where a deployment cannot offer it, as a drive whose app
 * registration is missing (specs/epics/pixelroll-redesign, risk PXD-B).
 */
export const STORAGE_NAMES: string[] = [
  "Google Drive",
  "Dropbox",
  "OneDrive",
  "Box",
  "pCloud",
  "Cloudflare R2",
  "Amazon S3",
  "Backblaze B2",
  "Azure Blob",
  "Google Cloud Storage",
  "Wasabi",
  "Storj",
  "IDrive e2",
  "Hetzner Object Storage",
  "Scaleway Object Storage",
  "Koofr",
  "Nextcloud",
  "ownCloud",
  "Synology NAS",
  "MinIO",
  "Garage",
  "Ceph Object Gateway",
  "S3-compatible buckets",
  "WebDAV servers",
];
