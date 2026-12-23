/**
 * The storage services the landing page names, in plain text: what the
 * console's picker offers (apps/storage-hub-worker/src/manifests.ts and the
 * presets of packages/storage-adapters). Being
 * named says that PixelRoll works with a service, not that it was tried on a
 * real account or that its owner knows of us.
 *
 * Google Drive, Dropbox, OneDrive, Box and pCloud are left out until the owner
 * has registered an app with each (specs/epics/pixelroll-redesign, risk PXD-B).
 * To put one back, add its name here and take it out of `LATER` in
 * tests/web-console-next/src/storage-names.test.ts.
 */
export const STORAGE_NAMES: string[] = [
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
