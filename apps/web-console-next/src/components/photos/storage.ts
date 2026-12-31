// Pure helpers for the Storage pages (PXC-1 to PXC-3): what the numbers mean,
// in words. No React, so tests/web-console-next can hold them to it.

import type { StorageConnection, StorageConnectionDetail, StorageHealth, StorageProviderManifest, StorageTransfer } from "@saas/contracts/photos";
import type { DrainProgress, PlacementStrategy, Rebalance, RepairReason, ScrubRun, StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { formatBytes, limitBytes } from "./photos";
import type { SectionTab } from "./tabs";

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export const storageTabs = (slug: string): SectionTab[] => {
  const at = `/orgs/${slug}/storage`;
  return [
    { href: at, label: "Connections", exact: true },
    { href: `${at}/health`, label: "Health" },
    { href: `${at}/policies`, label: "Rules for copies" },
    { href: `${at}/pools`, label: "Pools" },
    { href: `${at}/transfers`, label: "Transfers" },
    { href: `${at}/agents`, label: "Agents" },
  ];
};

/** The number that matters most, and what to make of it. */
export interface Safety {
  /** Photos down to their last copy: what the API counts, unchanged. */
  lastCopy: number;
  missing: number;
  lost: number;
  tone: "success" | "warning" | "destructive";
  text: string;
  /** They could not be counted: the numbers say nothing. */
  unknown?: boolean;
}

export function safetyOf(h: Pick<StorageHealth, "replicas">, connections: StorageConnection[] | null): Safety {
  // Not counted is not none.
  if (!h.replicas) return { lastCopy: 0, missing: 0, lost: 0, tone: "warning", unknown: true, text: "Could not check just now. Trying again." };
  const { lastCopy, underReplicated: missing, lost } = h.replicas;
  const base = { lastCopy, missing, lost };
  if (lost > 0) return { ...base, tone: "destructive", text: `${plural(lost, "photo has", "photos have")} no good copy that PixelRoll can reach.` };
  if (lastCopy > 0) return { ...base, tone: "destructive", text: "They are copied first." };
  if (missing > 0) return { ...base, tone: "warning", text: "Some should have another copy." };
  // Nothing is owed, but one copy is all that was asked for.
  const keepers = connections?.filter((c) => c.role !== "spare" && (c.state === "active" || c.state === "paused"));
  if (keepers && keepers.length > 0 && !keepers.some((c) => c.role === "backup")) return { ...base, tone: "warning", text: "Every photo has only one copy. Add a backup." };
  return { ...base, tone: "success", text: "Every photo has the copies it should have." };
}

/** How the photos are kept, for the line in the menu that is there on every page. */
export interface Stand {
  text: string;
  /** Only what a person has to do something about is not quiet. */
  tone: "quiet" | "warn" | "bad";
}
/** null: it could not be read, which is never taken for safe. */
export function standOf(h: Pick<StorageHealth, "replicas" | "repairs"> | null, connections: StorageConnection[] | null, policies: StoragePolicy[] | null): Stand {
  const used = connections?.filter((c) => c.state !== "removed");
  if (used?.length === 0) return { text: "No storage", tone: "warn" };
  if (!h?.replicas || !used) return { text: "Could not be checked", tone: "quiet" };
  const safety = safetyOf(h as StorageHealth, used);
  if (safety.lost > 0 || safety.lastCopy > 0) return { text: "Storage needs you", tone: "bad" };
  const waits = Object.keys(h.repairs?.byReason ?? {}) as RepairReason[];
  const asks = waits.some((r) => (h.repairs!.byReason[r] ?? 0) > 0 && REPAIR_REASONS[r]?.needsYou);
  if (asks || used.some((c) => (c.breaker !== "closed" && c.breakerReason === "auth") || (c.nearlyFull && c.state === "active"))) return { text: "Storage needs you", tone: "warn" };
  if (safety.missing > 0) return { text: "Making copies", tone: "quiet" };
  if (safety.tone !== "success") return { text: "One copy each", tone: "warn" };
  // One main copy, and one on each backup. A policy may want another number, and for some photos only: then none is said.
  const copies = 1 + used.filter((c) => c.role === "backup" && c.state === "active").length;
  return { text: policies?.length === 0 && copies > 1 ? `All safe, ${copies} copies` : "All safe", tone: "quiet" };
}

/** Why photos wait for a copy, and what a person can do about it, most pressing first. */
export const REPAIR_REASONS: Record<RepairReason, { label: string; help: string; needsYou: boolean }> = {
  lost: { label: "No good copy left", help: "Reconnect that storage, or upload them again.", needsYou: true },
  no_connection: { label: "No storage to copy to", help: "Add storage.", needsYou: true },
  connections_full: { label: "Storage is full", help: "Free some space or add storage.", needsYou: true },
  connections_unavailable: { label: "Storage does not answer", help: "Tried again by itself.", needsYou: true },
  connections_read_only: { label: "Storage takes no new files", help: "Allow new files in its settings.", needsYou: true },
  copy_missing: { label: "A copy is missing", help: "Being made again.", needsYou: false },
  copy_damaged: { label: "A copy is damaged", help: "Being replaced.", needsYou: false },
  copy_wanted: { label: "Waiting for another copy", help: "Copied a few at a time.", needsYou: false },
  lock_wanted: { label: "Waiting to be locked", help: "A rule locks these copies against deletion, and that is still to be done.", needsYou: false },
  shards_wanted: { label: "Waiting to be split up", help: "A rule spreads these photos in parts over several connections, and that is still to be done.", needsYou: false },
  thumbnails: { label: "Only a thumbnail lacks a copy", help: "The photos are safe.", needsYou: false },
  copy_moving: { label: "A copy is moving", help: "The old one goes once the new one has been checked.", needsYou: false },
  check: { label: "About to be looked at", help: "They changed.", needsYou: false },
};
export const REASON_ORDER = Object.keys(REPAIR_REASONS) as RepairReason[];

export interface Waiting {
  reason: string;
  count: number;
  label: string;
  help: string;
  needsYou: boolean;
}

/** The reasons that hold photos up, in order; one this console does not know is still counted. */
export function waitingBy(counts: Partial<Record<string, number>>): Waiting[] {
  const known = REASON_ORDER.filter((r) => (counts[r] ?? 0) > 0).map((r) => ({ reason: r, count: counts[r]!, ...REPAIR_REASONS[r] }));
  const other = Object.entries(counts).filter(([r, n]) => (n ?? 0) > 0 && !Object.hasOwn(REPAIR_REASONS, r)).map(([reason, n]) => ({ reason, count: n!, label: "Waiting", help: "They are tried again by themselves.", needsYou: false }));
  return [...known, ...other];
}

/** How far emptying a connection has come. */
export function drainOf(d: DrainProgress): { done: boolean; share: number; text: string } {
  const done = d.left === 0;
  // A photo can land in the moment before draining begins, so there may be more left than there were.
  const all = Math.max(d.copies, d.left);
  if (done) return { done, share: 1, text: "It is empty. No photo counts on it any more." };
  return { done, share: all ? (all - d.left) / all : 0, text: `${(all - d.left).toLocaleString("en-US")} of ${plural(all, "file")} moved, ${d.left.toLocaleString("en-US")} to go.` };
}

/** Whether a connection can be emptied, and why not. */
export function drainBlocker(c: StorageConnection, all: StorageConnection[]): string | null {
  const others = all.filter((x) => x.id !== c.id && x.state === "active" && (x.mode === "rw" || x.mode === "append"));
  if (others.length === 0) return "There is no other connection its photos could go to. Add one first.";
  if (c.role === "primary" && !all.some((x) => x.id !== c.id && x.role === "primary" && (x.state === "active" || x.state === "paused"))) return "It is the only primary. Make another connection primary first, in its settings.";
  return null;
}

/** What follows from giving a connection another role: it can copy, or remove, every photo there. */
export function roleChange(c: StorageConnectionDetail, role: StorageConnection["role"]): string | null {
  if (role === c.role) return null;
  if (role === "backup") return "PixelRoll starts copying every photo here. That can take a while and uses space and traffic.";
  if (role === "spare") return `The ${plural(c.copies, "file")} on it are given up, each only after the photo's other copies have been checked. It then takes photos only when the others are full.`;
  return c.role === "backup" ? "It no longer holds a copy of every photo by itself: new photos go to one of your primaries." : "New photos can have their main copy here.";
}

export const STRATEGIES: Record<PlacementStrategy, { label: string; help: string }> = {
  rendezvous: { label: "Spread evenly", help: "By priority. Adding a connection moves nothing that is there already." },
  priority_fill: { label: "Fill one after another", help: "The highest priority first, until it is full." },
  balance: { label: "Keep equally full", help: "New photos go to whichever has most room left, as a share." },
  two_choices: { label: "Emptier of two", help: "Two are drawn, and the emptier one takes the photo." },
  latency: { label: "Fastest first", help: "New photos go to whichever answers quickest." },
};

export interface PoolForm {
  name: string;
  strategy: PlacementStrategy;
  connectionIds: string[];
}
export const poolForm = (p: StoragePool | null): PoolForm => (p ? { name: p.name, strategy: p.strategy, connectionIds: p.connectionIds } : { name: "", strategy: "rendezvous", connectionIds: [] });
export function poolProblems(f: PoolForm): Partial<Record<"name" | "connectionIds", string>> {
  return {
    ...(f.name.trim() ? (f.name.trim().length > 80 ? { name: "Keep the name under 80 characters." } : {}) : { name: "Enter a name." }),
    ...(f.connectionIds.length ? {} : { connectionIds: "Choose at least one connection." }),
  };
}

/** The space of several connections together; null where one of them has no known limit. */
export function poolSpace(members: StorageConnection[]): { text: string; share: number | null } {
  const spaces = members.map((c) => ({ used: c.quotaUsed ?? c.usedBytes, limit: [c.capBytes, c.quotaTotal].filter((n): n is number => n !== null && n > 0) }));
  const used = spaces.reduce((n, s) => n + (s.used ?? 0), 0);
  if (members.length === 0) return { text: "No connections", share: null };
  if (spaces.some((s) => s.limit.length === 0)) return { text: `${formatBytes(used)} used`, share: null };
  const total = spaces.reduce((n, s) => n + Math.min(...s.limit), 0);
  return { text: `${formatBytes(used)} of ${formatBytes(total)}`, share: Math.min(1, used / total) };
}

export function rebalanceText(r: Rebalance, names: { pool: (id: string) => string; connection: (id: string) => string }): { title: string; detail: string } {
  const title = r.reason === "high_water" && r.connectionId ? `Making room on ${names.connection(r.connectionId)}` : r.poolId ? `Rebalancing ${names.pool(r.poolId)}` : "Rebalancing everything";
  const moved = `${r.moved.toLocaleString("en-US")} of ${plural(r.planned, "copy", "copies")} moved (${formatBytes(r.bytes)})`;
  if (r.state === "canceled") return { title, detail: `Stopped. ${moved}.` };
  if (r.state === "done") return { title, detail: r.moved === 0 ? "Nothing had to move." : `Done. ${moved}.` };
  return { title, detail: r.planned === 0 ? "Looking for copies to move." : `${moved} so far.` };
}

export function scrubText(s: ScrubRun, connection: (id: string) => string): { title: string; detail: string; tone: "secondary" | "success" | "warning" | "destructive"; badge: string } {
  const what = s.kind === "sample" ? "Read a sample of files in full" : "Checked every copy";
  const title = s.connectionId ? `${what} on ${connection(s.connectionId)}` : what;
  const bad = s.missing + s.mismatch;
  const parts = [plural(s.checked, "copy", "copies") + " checked"];
  if (s.missing) parts.push(`${s.missing.toLocaleString("en-US")} missing`);
  if (s.mismatch) parts.push(`${s.mismatch.toLocaleString("en-US")} damaged`);
  if (bad) parts.push(`${s.repaired.toLocaleString("en-US")} repaired`);
  if (s.errors) parts.push(`${s.errors.toLocaleString("en-US")} could not be checked`);
  const detail = `${parts.join(", ")}.`;
  if (!s.finishedAt) return { title, detail, tone: "secondary", badge: "Running" };
  if (bad > s.repaired) return { title, detail, tone: "destructive", badge: `${(bad - s.repaired).toLocaleString("en-US")} to repair` };
  if (bad) return { title, detail, tone: "warning", badge: "Repaired" };
  if (s.errors) return { title, detail, tone: "warning", badge: "Incomplete" };
  return { title, detail, tone: "success", badge: "All good" };
}

/** Something that can be connected: a service to sign in to, or a preset of one that takes keys. */
export interface StorageOption {
  /** What the address of the add page carries: `google-drive`, `s3-compatible.r2`. */
  id: string;
  name: string;
  provider: StorageProviderManifest;
  preset: string | null;
  group: "drive" | "cloud" | "own" | "home";
}
export const OPTION_GROUPS: Record<StorageOption["group"], { title: string; help: string }> = {
  drive: { title: "Cloud drives", help: "" },
  cloud: { title: "Cloud storage", help: "" },
  own: { title: "Your own server", help: "Reachable over https" },
  home: { title: "At home", help: "Through the PixelRoll agent" },
};
const OWN = new Set(["minio", "garage", "ceph", "other", "nextcloud", "owncloud", "synology"]);

export function storageOptions(providers: StorageProviderManifest[]): StorageOption[] {
  return providers.flatMap((p): StorageOption[] => {
    if (p.connect === "oauth") return [{ id: p.id, name: p.displayName, provider: p, preset: null, group: "drive" }];
    if (p.connect === "agent") return [{ id: p.id, name: p.displayName, provider: p, preset: null, group: "home" }];
    if (p.presets.length === 0) return [{ id: p.id, name: p.displayName, provider: p, preset: null, group: "own" }];
    return p.presets.map((x) => ({
      id: `${p.id}.${x.id}`,
      name: x.id === "other" ? (p.id === "webdav" ? "Another WebDAV server" : p.id === "azure-blob" ? "Azure Blob at another address" : "Another S3-compatible service") : p.id === "azure-blob" && x.id !== "global" ? x.label : p.id === "azure-blob" ? "Azure Blob" : x.label,
      provider: p,
      preset: x.id,
      group: OWN.has(x.id) && p.id !== "azure-blob" ? ("own" as const) : ("cloud" as const),
    }));
  });
}
/** "Takes files of up to 2 GB.", where the server gives a limit low enough to matter. */
export function fileLimit(o: Pick<StorageOption, "provider" | "preset">): string | null {
  const most = o.provider.presets.find((p) => p.id === o.preset)?.maxFileBytes ?? o.provider.maxFileBytes;
  return most ? `Takes files of up to ${limitBytes(most)}.` : null;
}
/** The server says when a service cannot be signed in to here. When it says nothing, it can be tried. */
export const canChoose = (o: Pick<StorageOption, "provider">): boolean => o.provider.available !== false;
export const findOptions = (all: StorageOption[], typed: string): StorageOption[] => {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((o) => words.every((w) => `${o.name} ${o.provider.displayName}`.toLowerCase().includes(w)));
};

export const TRANSFER_FILTERS = [
  { id: "all", label: "All" },
  { id: "going", label: "Under way" },
  { id: "failed", label: "Failed" },
  { id: "done", label: "Done" },
] as const;
export type TransferFilter = (typeof TRANSFER_FILTERS)[number]["id"];
export const inFilter = (t: Pick<StorageTransfer, "state">, f: TransferFilter): boolean => f === "all" || (f === "going" ? t.state === "queued" || t.state === "running" : f === "done" ? t.state === "done" || t.state === "canceled" : t.state === "failed");

/** What removing a connection leaves behind. */
export function removedText(label: string, left: { files: number; bytes: number }): string {
  return left.files ? `${label} was removed. ${plural(left.files, "file")} of deleted photos (${formatBytes(left.bytes)}) stay in your account, most of them in .photos/trash.` : `${label} was removed.`;
}

/**
 * What becomes of the files of photos deleted for good. `days` is the longest
 * any connection keeps them; null while that is not known.
 */
export function erasedText(days: number | null): string {
  if (days === 0) return "The originals and thumbnails are deleted from your storage at once too.";
  const when = days === null ? "deleted there after the number of days set for each connection, 90 at most" : `deleted there within ${plural(days, "day")}`;
  return `The originals go to the folder .photos/trash on your own storage and are ${when}. Thumbnails are deleted at once.`;
}

export function removeText(c: StorageConnectionDetail): string {
  const trash = c.trash.files ? ` ${plural(c.trash.files, "file")} of deleted photos (${formatBytes(c.trash.bytes)}) in its .photos/trash folder stay in your account too: PixelRoll cannot delete them later. To leave none, cancel and empty its trash first.` : "";
  return `PixelRoll forgets how to sign in and stops using it. Files on it stay where they are.${trash}`;
}
