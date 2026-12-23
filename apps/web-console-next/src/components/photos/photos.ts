// Pure helpers for the Photos and Storage pages (PX-16). No React, so they
// are unit-tested in tests/web-console-next.

import type { ConnectionProbeReport, PhotoAsset, StorageConnection, StorageProviderPreset, TimelineBucket } from "@saas/contracts/photos";

export const ROLE_LABEL: Record<StorageConnection["role"], string> = {
  primary: "Primary",
  backup: "Backup",
  spare: "Spare",
};

export const ROLE_HELP: Record<StorageConnection["role"], string> = {
  primary: "Holds the library's main copy.",
  backup: "Keeps a guaranteed copy of every photo.",
  spare: "Holds no guaranteed copy; takes overflow when others are full.",
};

/** "2 of 2 copies", or "1 of 2 copies" when one is missing. */
export function copiesLabel(c: PhotoAsset["copies"]): string {
  return `${c.verified} of ${c.wanted} ${c.wanted === 1 ? "copy" : "copies"}`;
}

export function copiesTone(c: PhotoAsset["copies"]): "ok" | "warn" | "bad" {
  if (c.verified === 0) return "bad";
  return c.verified >= c.wanted ? "ok" : "warn";
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** "May 2023" for "2023-05". */
export function bucketLabel(bucket: string): string {
  const [y, m] = bucket.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function totalPhotos(buckets: TimelineBucket[]): number {
  return buckets.reduce((n, b) => n + b.count, 0);
}

/** Names for a provider id, where its manifest is not at hand. */
export const PROVIDER_NAMES: Record<string, string> = { "s3-compatible": "S3-compatible", "google-drive": "Google Drive", dropbox: "Dropbox", onedrive: "OneDrive" };

/** The role a new connection gets by default: primary first, then backup. */
export function defaultRole(existing: StorageConnection[]): StorageConnection["role"] {
  return existing.some((c) => c.state !== "removed") ? "backup" : "primary";
}

/**
 * A provider's sign-in returns the browser to the Storage page with
 * `?storageCredential=isc_…&provider=…`, or `?connectError=…&provider=…`.
 */
export function readConnectReturn(search: string): { ref: string; provider: string } | { error: string } | null {
  const q = new URLSearchParams(search);
  const ref = q.get("storageCredential");
  const provider = q.get("provider") ?? "";
  if (ref && /^isc_[0-9a-f]{32}$/.test(ref) && Object.hasOwn(PROVIDER_NAMES, provider)) return { ref, provider };
  const name = Object.hasOwn(PROVIDER_NAMES, provider) ? PROVIDER_NAMES[provider]! : "That storage";
  switch (q.get("connectError")) {
    case null:
      return null;
    case "denied":
      return { error: `${name} access was not granted.` };
    case "scope":
      return { error: `${name} was connected without all the access PixelRoll asked for. Try again and leave every box ticked.` };
    default:
      return { error: `${name} could not be connected. Try again.` };
  }
}

export interface S3Form {
  label: string;
  /** A preset id from the provider's manifest. */
  preset: string;
  /** What the preset asks for: a region, an account ID. */
  variables: Record<string, string>;
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  role: StorageConnection["role"];
}

export const EMPTY_S3: S3Form = { label: "", preset: "r2", variables: {}, endpoint: "", bucket: "", region: "auto", accessKeyId: "", secretAccessKey: "", role: "primary" };

/**
 * The endpoint and region a preset gives with what was typed into it. A
 * preset without an endpoint of its own keeps the typed one.
 */
export function fillPreset(f: S3Form, preset: StorageProviderPreset | undefined): { endpoint: string; region: string } {
  const typed = { endpoint: f.endpoint.trim(), region: f.region.trim() || "auto" };
  if (!preset) return typed;
  const fill = (t: string) => t.replace(/\{(\w+)\}/g, (_all, key: string) => (f.variables[key] ?? "").trim().toLowerCase());
  const endpoint = preset.endpoint === null ? typed.endpoint : fill(preset.endpoint);
  // "Other" has no region to suggest, so the typed one counts.
  return { endpoint, region: preset.id === "other" ? typed.region : fill(preset.region) || "auto" };
}

/** What a preset still needs before it can be used. */
export function presetProblems(f: S3Form, preset: StorageProviderPreset | undefined): string[] {
  return (preset?.variables ?? []).filter((v) => !/^[A-Za-z0-9-]+$/.test((f.variables[v.key] ?? "").trim())).map((v) => `Enter the ${v.label.charAt(0).toLowerCase()}${v.label.slice(1)}.`.replace("cloudflare", "Cloudflare"));
}

/** One line for what a connection check found. */
export function probeSummary(r: ConnectionProbeReport): string {
  if (!r.ok) {
    const failed = r.probes.find((p) => !p.ok);
    switch (failed?.error?.split(":")[0]) {
      case "auth":
      case "connection_tripped":
        return `${r.connection.label} no longer accepts its credentials. Reconnect it.`;
      case "scope":
        return `${r.connection.label} refused access. Check what its key is allowed to do.`;
      case "quota":
        return `${r.connection.label} is full.`;
      case "throttled":
        return `${r.connection.label} is limiting requests right now. Try again in a few minutes.`;
      default:
        return `${r.connection.label} did not answer as expected. Try again in a few minutes.`;
    }
  }
  const ms = r.probes.find((p) => p.kind === "latency")?.latencyMs;
  return `${r.connection.label} works${ms === undefined ? "" : ` and answered in ${ms} ms`}.`;
}

export function s3Problems(f: S3Form): string[] {
  const out: string[] = [];
  try {
    if (new URL(f.endpoint).protocol !== "https:") out.push("The endpoint must be an https URL.");
  } catch {
    out.push("The endpoint must be an https URL.");
  }
  if (!/^[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$/.test(f.bucket)) out.push("Enter the bucket name.");
  if (!f.accessKeyId.trim()) out.push("Enter the access key ID.");
  if (f.secretAccessKey.length < 8) out.push("Enter the secret access key.");
  return out;
}

/** A friendly line for an API error code from these pages. */
export function photosErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case "no_connections":
      return "Add a storage connection before uploading.";
    case "provider_not_configured":
      return "This provider isn't set up on this server yet. Ask its owner to register an OAuth client for it.";
    case "connection_check_failed":
      return "That storage didn't accept a test file. Check the endpoint, bucket and keys.";
    case "credential_in_use":
      return "That account is already connected.";
    case "forbidden":
      return "Only an owner or admin of this workspace can change its storage.";
    case "not_drained":
      return "This connection still holds copies. Move them off it before removing it.";
    case "policy_invalid":
      return "A library keeps at least one primary connection.";
    case "unsupported_media_type":
      return "That file type isn't supported yet.";
    case "payload_too_large":
      return "Files over 95 MB aren't supported yet.";
    default:
      return fallback;
  }
}

export const UPLOAD_TYPES = "image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,image/gif,image/tiff,video/mp4,video/quicktime";
