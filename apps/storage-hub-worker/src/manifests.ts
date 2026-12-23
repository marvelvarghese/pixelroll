// Storage provider manifests (design §4: "storage and AI providers become
// manifests"). What a provider is, how it connects, what it guarantees. The
// console builds its "Add connection" form from these; storage-hub builds an
// adapter from a manifest plus a credential minted from custody.
import type { OAuthAvailability, StorageProviderManifest } from "@saas/contracts/photos";
import { AZURE_CAPABILITIES, AZURE_PRESETS, BOX_CAPABILITIES, DRIVE_CAPABILITIES, DROPBOX_CAPABILITIES, HOME_AGENT_CAPABILITIES, ONEDRIVE_CAPABILITIES, PCLOUD_CAPABILITIES, PIECES_MAX_BYTES, S3_CAPABILITIES, S3_PRESETS, WEBDAV_CAPABILITIES, WEBDAV_PRESETS } from "@saas/storage-adapters";

export interface StorageManifest extends StorageProviderManifest {
  id: "s3-compatible" | "google-drive" | "dropbox" | "onedrive" | "box" | "pcloud" | "azure-blob" | "webdav" | "home-agent";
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
    access: [],
    notes: "Path-style requests signed with SigV4. Use a key scoped to this one bucket. S3 reports no quota: set a cap to have one.",
  },
  {
    id: "google-drive",
    displayName: "Google Drive",
    connect: "oauth",
    fields: [],
    capabilities: DRIVE_CAPABILITIES,
    presets: [],
    access: [
      { id: "app", label: "Only PixelRoll's files", notes: "PixelRoll sees the files it creates, in a PixelRoll folder, and nothing else in the Drive." },
      { id: "full", label: "Read the whole Drive", notes: "PixelRoll can also list and read the photos already in the Drive. It still changes only its own files. Google shows a warning until this server's owner has had the app verified." },
    ],
    notes: "New files go to a PixelRoll folder in My Drive.",
  },
  {
    id: "dropbox",
    displayName: "Dropbox",
    connect: "oauth",
    fields: [],
    capabilities: DROPBOX_CAPABILITIES,
    presets: [],
    access: [
      { id: "app", label: "Only PixelRoll's folder", notes: "PixelRoll sees its own folder under Apps, and nothing else in the Dropbox." },
      { id: "full", label: "Read the whole Dropbox", notes: "PixelRoll can also list and read the photos already in the Dropbox. Dropbox has no read-only version of this: PixelRoll writes only to its own folder, but the permission allows more." },
    ],
    notes: "New files go to PixelRoll's own folder.",
  },
  {
    id: "onedrive",
    displayName: "OneDrive",
    connect: "oauth",
    fields: [],
    capabilities: ONEDRIVE_CAPABILITIES,
    presets: [],
    access: [
      { id: "app", label: "Only PixelRoll's folder", notes: "PixelRoll sees its own folder under Apps, and nothing else in the OneDrive." },
      { id: "full", label: "Read the whole OneDrive", notes: "PixelRoll can also list and read the photos already in the OneDrive. It can write only to its own folder." },
    ],
    notes: "Personal and work or school accounts. New files go to PixelRoll's folder under Apps.",
  },
  {
    id: "box",
    displayName: "Box",
    connect: "oauth",
    fields: [],
    capabilities: BOX_CAPABILITIES,
    presets: [],
    access: [
      { id: "app", label: "Only PixelRoll's folder", notes: "PixelRoll uses its own folder and looks at nothing else. Box has no permission as narrow as that: the one it asks for allows more." },
      { id: "full", label: "Read the whole Box", notes: "PixelRoll can also list and read the photos already in the Box. It writes only to its own folder, but the permission Box asks for allows more." },
    ],
    notes: "New files go to a PixelRoll folder.",
  },
  {
    id: "pcloud",
    displayName: "pCloud",
    connect: "oauth",
    fields: [],
    capabilities: PCLOUD_CAPABILITIES,
    presets: [],
    access: [
      { id: "app", label: "Only PixelRoll's folder", notes: "PixelRoll uses its own folder and looks at nothing else. The permission pCloud gives can allow more." },
      { id: "full", label: "Read the whole pCloud", notes: "PixelRoll can also list and read the photos already in the pCloud. It writes only to its own folder, but the permission pCloud gives allows more." },
    ],
    notes: "Accounts in the United States and in Europe. New files go to a PixelRoll folder.",
    maxFileBytes: PIECES_MAX_BYTES,
  },
  {
    id: "azure-blob",
    displayName: "Azure Blob container",
    connect: "keys",
    fields: [
      { key: "url", label: "Address", secret: false, required: true, placeholder: "https://account.blob.core.windows.net" },
      { key: "account", label: "Storage account", secret: false, required: true },
      { key: "container", label: "Container", secret: false, required: true, placeholder: "photos" },
      { key: "accountKey", label: "SAS token or account key", secret: true, required: true },
    ],
    capabilities: AZURE_CAPABILITIES,
    presets: AZURE_PRESETS.map((p) => ({ ...p, region: "" })),
    access: [],
    notes: "A SAS token for the one container is safer than the account's key, which opens the whole account. It ends on the date you choose, and then PixelRoll asks for a new one. Azure reports no quota: set a limit to have one.",
  },
  {
    id: "webdav",
    displayName: "WebDAV server",
    connect: "keys",
    fields: [
      { key: "url", label: "Address", secret: false, required: true, placeholder: "https://dav.example.com/files" },
      { key: "username", label: "User name", secret: false, required: true },
      { key: "password", label: "App password", secret: true, required: true },
    ],
    capabilities: WEBDAV_CAPABILITIES,
    presets: WEBDAV_PRESETS.map((p) => ({ ...p, region: "" })),
    access: [],
    notes: "Nextcloud, ownCloud, Synology, Koofr and other WebDAV servers. Files go to a pixelroll folder.",
  },
  {
    id: "home-agent",
    displayName: "Folder at home",
    connect: "agent",
    fields: [],
    capabilities: HOME_AGENT_CAPABILITIES,
    presets: [],
    access: [],
    notes: "A folder on your own computer or NAS, through the PixelRoll agent you run there. No port is opened. While the machine is off, its copies wait for it.",
  },
];

export function manifest(id: string): StorageManifest | null {
  return MANIFESTS.find((m) => m.id === id) ?? null;
}

/** The providers with whether each can be signed in to; as they are where nothing is known about one. */
export function withAvailability(all: StorageManifest[], can: OAuthAvailability | null): StorageManifest[] {
  return all.map((m) => {
    const levels = m.connect === "oauth" && can && Object.hasOwn(can, m.id) ? can[m.id] : undefined;
    if (!Array.isArray(levels)) return m;
    return { ...m, available: m.access.some((a) => levels.includes(a.id)), access: m.access.map((a) => ({ ...a, available: levels.includes(a.id) })) };
  });
}
