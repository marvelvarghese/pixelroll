/**
 * The storage services the landing page names, in plain text: what the
 * console's picker offers (apps/storage-hub-worker/src/manifests.ts and the
 * presets of packages/storage-adapters). Being
 * named says that PixelRoll works with a service, not that it was tried on a
 * real account or that its owner knows of us. This is the one place: take a
 * name out here where a deployment cannot offer it, as a drive whose app
 * registration is missing (specs/epics/pixelroll-redesign, risk PXD-B).
 */
export const STORAGE_KINDS: { id: string; title: string; text: string; names: string[]; more?: string }[] = [
  { id: "drive", title: "A cloud drive", text: "You sign in there. PixelRoll never sees your password.", names: ["Google Drive", "Dropbox", "OneDrive", "Box", "pCloud"] },
  { id: "cloud", title: "Cloud storage you rent", text: "Connected with a key.", names: ["Cloudflare R2", "Amazon S3", "Backblaze B2", "Azure Blob", "Google Cloud Storage", "Wasabi", "Storj", "IDrive e2", "Hetzner Object Storage", "Scaleway Object Storage"], more: "other S3-compatible buckets" },
  { id: "own", title: "Your own server", text: "One that can be reached from the internet over https.", names: ["Nextcloud", "ownCloud", "Synology NAS", "MinIO", "Garage", "Ceph Object Gateway"], more: "other WebDAV and S3-compatible servers" },
];
