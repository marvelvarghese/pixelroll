// Pure helpers for the Photos and Storage pages (PX-16). No React, so they
// are unit-tested in tests/web-console-next.

import type { ConnectionProbe, ConnectionProbeReport, FileIndexStatus, PhotoAsset, StorageConnection, StorageProviderManifest, StorageTransfer, TimelineBucket, UpdateConnectionInput } from "@saas/contracts/photos";

export const ROLE_LABEL: Record<StorageConnection["role"], string> = {
  primary: "Primary",
  backup: "Backup",
  spare: "Spare",
};

export const ROLE_HELP: Record<StorageConnection["role"], string> = {
  primary: "Holds the main copy of your photos. With several, each photo goes to one of them.",
  backup: "Keeps a copy of every photo, also those you have already.",
  spare: "Takes photos only when the others are full.",
};

/** "2 of 2 copies", or "1 of 2 copies" when one is missing. */
export function copiesLabel(c: PhotoAsset["copies"]): string {
  return `${c.verified} of ${c.wanted} ${c.wanted === 1 ? "copy" : "copies"}`;
}

export function copiesTone(c: PhotoAsset["copies"]): "ok" | "warn" | "bad" {
  if (c.verified === 0) return "bad";
  return c.verified >= c.wanted ? "ok" : "warn";
}

/** A limit as people say it: 2 GB, not 2.0 GB. */
export const limitBytes = (n: number): string => formatBytes(n).replace(".0 ", " ");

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
export const PROVIDER_NAMES: Record<string, string> = { "s3-compatible": "S3-compatible", "google-drive": "Google Drive", dropbox: "Dropbox", onedrive: "OneDrive", box: "Box", pcloud: "pCloud", "azure-blob": "Azure Blob", webdav: "WebDAV", "home-agent": "Folder at home" };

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

/** A form for any provider whose credential is typed in, built from its manifest. */
export interface KeysForm {
  label: string;
  preset: string;
  variables: Record<string, string>;
  /** By the manifest's field keys. The first field is the address a preset can fill in. */
  values: Record<string, string>;
  role: StorageConnection["role"];
}

export const emptyKeys = (m: StorageProviderManifest | undefined, role: StorageConnection["role"]): KeysForm => ({ label: "", preset: m?.presets[0]?.id ?? "", variables: {}, values: {}, role });

/** A preset's own text with what was typed put in. */
const typedInto = (text: string, f: KeysForm, wash: (key: string, typed: string) => string): string => text.replace(/\{(\w+)\}/g, (_all, key: string) => wash(key, (f.variables[key] ?? f.values[key] ?? "").trim()));

/** The fields to ask for: not the address, or the region, a preset knows by itself. */
export function askedFields(m: StorageProviderManifest, presetId: string) {
  const preset = m.presets.find((p) => p.id === presetId);
  return m.fields.filter((f, i) => (i > 0 || !preset?.endpoint) && (f.key !== "region" || !preset || preset.id === "other"));
}

/** The credentials to send, with a preset's address filled in; or what is wrong, by field (`var:…` for what only the preset asks). */
export function keysCredentials(m: StorageProviderManifest, f: KeysForm): { credentials: Record<string, string> } | { problems: Record<string, string> } {
  const preset = m.presets.find((p) => p.id === f.preset);
  const address = m.fields[0]!.key;
  const values = Object.fromEntries(m.fields.map((x) => [x.key, x.secret ? (f.values[x.key] ?? "") : (f.values[x.key] ?? "").trim()]));
  const lower = (s: string) => (/^([A-Z]{2}|Cloudflare)/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
  const problems: Record<string, string> = {};
  for (const v of preset?.variables ?? []) if (!(f.variables[v.key] ?? "").trim()) problems[`var:${v.key}`] = `Enter the ${lower(v.label)}.`;
  if (preset?.endpoint) {
    // A bucket service's variables are part of a host name; a server's can be a path or a person's name.
    const s3 = m.id === "s3-compatible";
    for (const v of s3 ? preset.variables : []) if ((f.variables[v.key] ?? "").trim() && !/^[A-Za-z0-9-]+$/.test(f.variables[v.key]!.trim())) problems[`var:${v.key}`] = `The ${lower(v.label)} has only letters, digits and dashes.`;
    values[address] = typedInto(preset.endpoint, f, (key, typed) =>
      // A pasted https:// in front of a server name is meant well; a port stays as it is.
      s3 ? typed.toLowerCase() : key === "host" ? typed.replace(/^https?:\/\//, "").replace(/\/+$/, "") : typed.replace(/^\/+|\/+$/g, "").split("/").map(encodeURIComponent).join("/"),
    );
  }
  if (preset?.region && preset.id !== "other" && "region" in values) values.region = typedInto(preset.region, f, (_key, typed) => typed.toLowerCase());
  for (const x of m.fields) if (x.required && !values[x.key] && !(x.key === address && preset?.endpoint)) problems[x.key] = `Enter the ${lower(x.label)}.`;
  if (Object.keys(problems).length === 0) {
    const at = preset?.endpoint ? (preset.variables[0] ? `var:${preset.variables[0].key}` : (m.fields[1]?.key ?? address)) : address;
    try {
      if (new URL(values[address]!).protocol !== "https:") problems[at] = "The address must start with https.";
    } catch {
      problems[at] = "That address is not valid.";
    }
  }
  if (values.bucket && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(values.bucket)) problems.bucket = "A bucket's name has 3 to 63 lowercase letters, digits, dots and dashes.";
  return Object.keys(problems).length ? { problems } : { credentials: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== "")) };
}

/** How a connection is doing, in a word or two. */
export function connectionStatus(c: StorageConnection): { label: string; tone: "secondary" | "destructive" | "warning" | "success" } {
  if (c.state === "draining") return { label: "Being emptied", tone: "warning" };
  if (c.state === "paused") return { label: "Paused", tone: "secondary" };
  // A computer at home is off at times, and its copies wait for it.
  if (c.agentId && c.breaker !== "closed" && c.breakerReason !== "auth") return { label: "Not connected", tone: "warning" };
  if (c.breaker === "open") return c.breakerReason === "auth" ? { label: "Needs reconnecting", tone: "destructive" } : { label: "Not responding", tone: "destructive" };
  if (c.breaker === "half_open") return { label: "Trying again", tone: "warning" };
  return c.healthScore < 0.6 ? { label: "Unreliable", tone: "warning" } : { label: "Healthy", tone: "success" };
}

/** How full a connection is, against the lower of its limit and what the provider gives. */
export function spaceOf(c: StorageConnection): { text: string; share: number | null } {
  const limits = [c.capBytes, c.quotaTotal].filter((n): n is number => n !== null && n > 0);
  const limit = limits.length ? Math.min(...limits) : null;
  // Some services do not say how full they are; what PixelRoll wrote there is known all the same.
  const used = c.quotaUsed ?? c.usedBytes;
  if (used === null) return { text: limit === null ? "Not known" : `Limit ${formatBytes(limit)}`, share: null };
  return limit === null ? { text: `${formatBytes(used)} used`, share: null } : { text: `${formatBytes(used)} of ${formatBytes(limit)}`, share: Math.min(1, used / limit) };
}

const PROBE_WORDS: Record<ConnectionProbe["kind"], string> = { auth: "its credentials", quota: "its free space", latency: "its speed", write: "a test file" };

/** A connection's checks, newest first: each is several probes made at one moment. */
export function checksOf(probes: ConnectionProbe[]): { at: string; ok: boolean; text: string }[] {
  const byTime = new Map<string, ConnectionProbe[]>();
  for (const p of probes) byTime.set(p.at, [...(byTime.get(p.at) ?? []), p]);
  return [...byTime].map(([at, all]) => {
    const failed = all.find((p) => !p.ok);
    const ms = all.find((p) => p.kind === "latency")?.latencyMs;
    return { at, ok: !failed, text: failed ? `Failed on ${PROBE_WORDS[failed.kind]}` : ms === undefined ? "Passed" : `Passed, answered in ${ms} ms` };
  });
}

/** "2024" for "Trips/2024/", "a.jpg" for "Trips/a.jpg". */
export const fileName = (path: string): string => path.replace(/\/$/, "").split("/").pop() || "(no name)";

/** The folders on the way to one, each with the prefix that opens it. */
export function pathSteps(prefix: string): { label: string; prefix: string }[] {
  const steps = [{ label: "All files", prefix: "" }];
  for (let at = prefix.indexOf("/"); at >= 0; at = prefix.indexOf("/", at + 1)) steps.push({ label: fileName(prefix.slice(0, at + 1)), prefix: prefix.slice(0, at + 1) });
  return steps;
}

/** Connections that can take files from this one. */
export const destinations = (source: StorageConnection, all: StorageConnection[]): StorageConnection[] => all.filter((c) => c.id !== source.id && c.state === "active" && (c.mode === "rw" || c.mode === "append"));

export const TRANSFER_KIND: Record<StorageTransfer["kind"], string> = { copy: "Copy", move: "Move", repair: "Repair", rebalance: "Rebalance", drain: "Emptying" };

export const TRANSFER_STATE: Record<StorageTransfer["state"], { label: string; tone: "secondary" | "destructive" | "success" | "default" }> = {
  queued: { label: "Waiting", tone: "secondary" },
  running: { label: "In progress", tone: "default" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "destructive" },
  canceled: { label: "Cancelled", tone: "secondary" },
};

/** What happened to a transfer, or why it waits. */
export function transferDetail(t: StorageTransfer): string {
  if (t.state === "done") return t.verifiedBy === "reading" ? "Checked by reading the copy back." : "Checked against the provider's own checksum.";
  if (!t.error) return "";
  const kept = t.kind === "move" ? " The file is still where it was." : "";
  const why = (() => {
    switch (t.error.split(":")[0]) {
      case "source_gone":
        return "The file is no longer there.";
      case "source_damaged":
        return `The file could not be read correctly, so no copy was kept.${kept}`;
      case "source_changed":
        return "The file changed while it was being moved, so the original was kept.";
      case "name_taken":
        return `A file with that name is already there.${kept}`;
      case "copy_there":
        return "That connection already has a copy of this photo.";
      case "locked":
        return "This copy is locked and cannot be removed yet.";
      case "quota":
      case "quota_exceeded":
        return `There is not enough space.${kept}`;
      case "scope":
        return "PixelRoll is not allowed to do that there.";
      case "invalid":
        return `The provider does not accept that name or file.${kept}`;
      case "connection_read_only":
      case "connection_paused":
        return "One of the connections does not allow this right now.";
      case "auth":
      case "connection_tripped":
        return "One of the connections needs attention.";
      default:
        return "It was interrupted.";
    }
  })();
  return t.state === "queued" ? `${why} It is tried again${t.nextTryAt ? ` at ${new Date(t.nextTryAt).toLocaleTimeString()}` : " soon"}.` : why;
}

/** How complete the list of a connection's files is. */
export function indexSummary(s: FileIndexStatus): string {
  if (s.error) return "PixelRoll could not look for changes; it tries again soon. The list may be out of date.";
  if (s.state !== "ready") return s.seen > 0 ? `Listing files: ${s.seen.toLocaleString("en-US")} so far.` : "Listing files. This can take a while.";
  const files = s.files === null ? "" : `${s.files.toLocaleString("en-US")} ${s.files === 1 ? "file" : "files"}`;
  return s.currentAt ? `${files}, last checked ${new Date(s.currentAt).toLocaleString()}` : files;
}

/** What can be changed about a connection, as its form holds it. */
export interface SettingsForm {
  label: string;
  role: StorageConnection["role"];
  mode: StorageConnection["mode"];
  tier: StorageConnection["tier"];
  /** In GB, empty for no limit. */
  capGb: string;
  priority: string;
  location: string;
}

export const MODE_LABEL: Record<StorageConnection["mode"], string> = {
  rw: "Read and write",
  append: "Add new files, change none",
  ro: "Read only",
  import: "Import from it only",
};

export const TIER_LABEL: Record<StorageConnection["tier"], string> = { hot: "Fast", warm: "Slower", cold: "Archive" };

const GB = 1024 ** 3;

export const settingsOf = (c: StorageConnection): SettingsForm => ({
  label: c.label,
  role: c.role,
  mode: c.mode,
  tier: c.tier,
  capGb: c.capBytes === null ? "" : String(Math.round((c.capBytes / GB) * 100) / 100),
  priority: String(c.priority),
  // Until somebody says where it is, a folder at home has its agent's id there.
  location: c.agentId && c.failureDomain.location === `home:${c.agentId}` ? "" : (c.failureDomain.location ?? ""),
});

/** Only what was changed, or what is wrong with it. */
export function settingsPatch(c: StorageConnection, f: SettingsForm): { patch: UpdateConnectionInput } | { problems: string[] } {
  const was = settingsOf(c);
  const patch: UpdateConnectionInput = {};
  const problems: string[] = [];
  if (!f.label.trim()) problems.push("Enter a name.");
  else if (f.label.trim() !== was.label) patch.label = f.label.trim();
  if (f.role !== was.role) patch.role = f.role;
  if (f.mode !== was.mode) patch.mode = f.mode;
  if (f.tier !== was.tier) patch.tier = f.tier;
  if (f.priority !== was.priority) patch.priority = Number(f.priority);
  if (f.capGb.trim() !== was.capGb) {
    const n = Number(f.capGb.trim().replace(",", "."));
    if (!f.capGb.trim()) patch.capBytes = null;
    else if (Number.isFinite(n) && Math.round(n * GB) > 0) patch.capBytes = Math.round(n * GB);
    else problems.push("The limit is a number of GB, or empty for no limit.");
  }
  if (f.location.trim() !== was.location) patch.failureDomain = { location: f.location.trim() || null };
  return problems.length ? { problems } : { patch };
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

/** A friendly line for an API error code from these pages. */
export function photosErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case "no_connections":
      return "Add a storage connection before uploading.";
    case "provider_not_configured":
      return "This service isn't set up on this PixelRoll yet.";
    case "connection_check_failed":
      return "That storage didn't accept a test file. Check the address and the keys or password.";
    case "credential_in_use":
      return "That account is already connected.";
    case "forbidden":
      return "Only an owner or admin of this workspace can change its storage.";
    case "different_account":
      return "That works, but it isn't the storage this connection uses. Sign in to the same account, or add it as a new connection.";
    case "different_access":
      return "Choose the same access as before, or add it as a new connection.";
    case "connection_limit_reached":
      return "You have reached the number of storage connections this server allows. Remove one first.";
    case "file_not_found":
      return "Some of these files are no longer there. Look for changes and try again.";
    case "connection_read_only":
      return "One of these connections doesn't allow that. Check what PixelRoll may do with it in its settings.";
    case "connection_paused":
      return "This connection is paused. Resume it first.";
    case "not_drained":
      return "This connection still holds copies. Move them off it before removing it.";
    case "policy_invalid":
      return "There has to be one primary connection. Make another one primary first.";
    case "same_place":
      return "Another connection already uses that very folder, so a copy there would not be a second one. Choose another folder or service.";
    case "place_unknown":
      return "Another connection does not answer, so PixelRoll cannot tell whether this is the same storage.";
    case "agent_offline":
      return "That computer is not connected now. Start the agent there and try again.";
    case "agent_limit_reached":
      return "You have paired as many computers as a workspace can have. Revoke one you no longer use.";
    case "pool_in_use":
      return "A policy uses this pool. Change the policy first.";
    case "not_in_album":
      return "Uploaded to your library, but not added to the album. Try again to add it.";
    case "library_locked":
      return "This library is encrypted and locked. Enter its passphrase first.";
    case "encrypted":
      return "This does not work with encrypted photos.";
    case "network_error":
      return "PixelRoll could not be reached. Check your connection and try again.";
    case "internal_error":
      return "Something went wrong on our side. Try again in a moment.";
    case "rate_limited":
      return "That was a lot of requests at once. Wait a moment and try again.";
    case "unsupported_media_type":
      return "That file type isn't supported yet.";
    case "payload_too_large":
      return "This is over 4 GB, too large for one download. Open the photo or video and download it by itself.";
    default:
      return fallback;
  }
}

/** The most the API takes in one request. */
export const MOST_WHOLE = 95 * 1024 * 1024;

/** Why a file did not get into a library. `maxBytes`: the largest that the storage takes, where it said so. */
export function uploadErrorMessage(code: string | undefined, maxBytes?: number): string {
  switch (code) {
    case "payload_too_large":
      return "This file is over 95 MB and has to go in parts. Load the page again, then upload it once more.";
    case "forbidden":
    case "library_forbidden":
      return "You may not add photos to this library.";
    case "large_upload_unsupported":
      return `${maxBytes ? `Your storage takes files of up to ${limitBytes(maxBytes)} from PixelRoll` : "Your storage takes no file this large from PixelRoll"}. Add storage that takes larger ones, then try again.`;
    case "too_many_uploads":
      return "You have 50 uploads that are not finished. Finish or drop some first.";
    case "quota_exceeded":
      return "Your storage has no room for this file.";
    case "checksum_mismatch":
      return "The file changed while it was uploaded, or did not arrive whole. Try again.";
    case "encryption_required":
      return "This library is encrypted. Load the page again, open it with its passphrase, and try again.";
    case "encryption_doubtful":
      return "This library was encrypted, and PixelRoll’s server says it is not. Nothing was sent. See the notice on the library.";
    case "plain_unsaid":
      return "This library is not encrypted, and nobody said yet that this is right. Try again to be asked.";
    case "encrypted_too_large":
      return "An encrypted library takes files of up to 95 MB.";
    default:
      return photosErrorMessage(code, "It could not be uploaded.");
  }
}

export const UPLOAD_TYPES = "image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,image/gif,image/tiff,video/mp4,video/quicktime";
