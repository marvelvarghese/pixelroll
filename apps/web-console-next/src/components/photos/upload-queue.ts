// Files on their way into a library. No React. How a file is sent is given to
// it; this decides which go when, and keeps what became of each.

import type { PhotoAsset } from "@saas/contracts/photos";

export interface Target {
  orgId: string;
  libraryId: string;
  /** What the person saw it called. */
  libraryName?: string;
  /** An album they go into as well. */
  albumId?: string;
  /** Its library is encrypted with this key: nothing goes there in the clear. */
  keyId?: string;
  /** The workspace's name in the address: its files are shown only there. */
  slug?: string;
}

export type UploadState = "waiting" | "reading" | "sending" | "checking" | "added" | "already" | "trashed" | "failed" | "cancelled";
export interface UploadItem {
  id: number;
  file: File;
  target: Target;
  state: UploadState;
  bytes: number;
  /** A large one's own id with the API, once it has one. */
  uploadId?: string;
  asset?: PhotoAsset;
  /** Why it failed: an API code. */
  code?: string;
  /** The largest file its storage takes, where that is why. */
  maxBytes?: number;
}

export interface Sent {
  asset: PhotoAsset;
  duplicate: boolean;
}
export interface Progress {
  /** `reading`: for its checksum, before anything is sent. */
  phase: "reading" | "sending" | "checking";
  bytes: number;
  uploadId: string | null;
}
/** Why a sending was told to stop: the person gave the file up. Otherwise it only stops, and can go on later. */
export const CANCELLED = "cancelled";
export type Send = (file: File, target: Target, how: { signal: AbortSignal; onProgress: (p: Progress) => void }) => Promise<Sent>;

/** Codes that would stop every other file too: no use in trying them one by one. */
const FOR_ALL = new Set(["no_connections", "unauthenticated", "forbidden", "library_forbidden", "not_found", "library_locked", "encryption_doubtful", "plain_unsaid"]);
const OVER = new Set<UploadState>(["added", "already", "trashed", "failed", "cancelled"]);
export const isOver = (i: UploadItem): boolean => OVER.has(i.state);

type Which = (i: UploadItem) => boolean;
const every: Which = () => true;

export interface Totals {
  files: number;
  over: number;
  bytes: number;
  sent: number;
  by: Record<UploadState, number>;
}

export class UploadQueue {
  private list: UploadItem[] = [];
  private readonly stops = new Map<number, AbortController>();
  private readonly listeners = new Set<() => void>();
  private n = 0;
  private v = 0;
  private told = 0;

  constructor(private readonly o: { send: Send; /** After each that is in the library. */ arrived?: (i: UploadItem) => void | Promise<void>; atOnce?: number }) {}

  items = (): readonly UploadItem[] => this.list;
  version = (): number => this.v;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  private changed(): void {
    this.v++;
    for (const fn of this.listeners) fn();
  }

  busy = (): boolean => this.list.some((i) => !isOver(i));

  add(files: File[], target: Target): void {
    // Those of the last time make room, unless something is still to be done about them.
    if (!this.busy()) this.list = this.list.filter((i) => i.state === "failed" || i.state === "trashed");
    this.list = [...this.list, ...files.map((file): UploadItem => ({ id: ++this.n, file, target, state: "waiting", bytes: 0 }))];
    this.changed();
    this.pump();
  }

  private set(id: number, change: Partial<UploadItem>): UploadItem | undefined {
    this.list = this.list.map((i) => (i.id === id ? { ...i, ...change } : i));
    this.changed();
    return this.list.find((i) => i.id === id);
  }

  private pump(): void {
    const free = (this.o.atOnce ?? 3) - this.stops.size;
    for (const i of this.list.filter((x) => x.state === "waiting").slice(0, Math.max(0, free))) void this.run(i);
  }

  private async run(i: UploadItem): Promise<void> {
    const stop = new AbortController();
    this.stops.set(i.id, stop);
    this.set(i.id, { state: "sending", bytes: 0 });
    let failed: string | null = null;
    try {
      const { asset, duplicate } = await this.o.send(i.file, i.target, {
        signal: stop.signal,
        onProgress: ({ phase, bytes, uploadId }) => {
          if (stop.signal.aborted) return;
          // A few times a second is enough to look at.
          const now = Date.now();
          const same = this.list.find((x) => x.id === i.id);
          if (same?.state === phase && (uploadId === null || same.uploadId === uploadId) && now - this.told < 150 && bytes < i.file.size) return;
          this.told = now;
          this.set(i.id, { bytes, state: phase, ...(uploadId ? { uploadId } : {}) });
        },
      });
      // Cancelled too late to matter: it is there, and is said to be.
      const done = this.set(i.id, { asset, bytes: i.file.size, state: !duplicate ? "added" : asset.trashedAt ? "trashed" : "already" });
      // Not in its album is not done: trying again finds the photo there, and adds it.
      if (done && done.state !== "trashed") await this.o.arrived?.(done);
    } catch (e) {
      if (!stop.signal.aborted || this.list.find((x) => x.id === i.id)?.asset) {
        failed = (e as { code?: string }).code ?? "network_error";
        const most = (e as { details?: { maxBytes?: unknown } }).details?.maxBytes;
        this.set(i.id, { state: "failed", code: failed, ...(typeof most === "number" ? { maxBytes: most } : {}) });
      }
    } finally {
      // Tried again before this one had stopped: the other has the handle now.
      if (this.stops.get(i.id) === stop) this.stops.delete(i.id);
      if (failed && FOR_ALL.has(failed)) {
        this.list = this.list.map((x) => (x.state === "waiting" && x.target.libraryId === i.target.libraryId ? { ...x, state: "failed", code: failed! } : x));
        this.changed();
      }
      this.pump();
    }
  }

  /** Stops one, or all that are not over. */
  cancel(which: Which = every): void {
    for (const i of this.list) {
      if (isOver(i) || !which(i)) continue;
      this.list = this.list.map((x) => (x.id === i.id ? { ...x, state: "cancelled" } : x));
      this.stops.get(i.id)?.abort(CANCELLED);
    }
    this.changed();
  }

  /** Stops some for a reason that may pass: they can be tried again. */
  stop(which: Which, code: string): void {
    for (const i of this.list) {
      if (isOver(i) || !which(i)) continue;
      this.list = this.list.map((x) => (x.id === i.id ? { ...x, state: "failed", code } : x));
      this.stops.get(i.id)?.abort(code);
    }
    this.changed();
  }

  /** Stops everything as if the page were closed: what is half there stays, to go on with. */
  leave(): void {
    this.list = this.list.map((x) => (isOver(x) ? x : { ...x, state: "cancelled" }));
    for (const stop of this.stops.values()) stop.abort();
    this.changed();
  }

  retry(which: Which = every): void {
    this.list = this.list.map((i): UploadItem => {
      if (i.state !== "failed" || !which(i)) return i;
      const again: UploadItem = { ...i, state: "waiting", bytes: 0 };
      delete again.code;
      delete again.maxBytes;
      return again;
    });
    this.changed();
    this.pump();
  }

  /** Those in the trash were taken out of it. */
  restored(assetIds: string[]): void {
    this.list = this.list.map((i) => (i.state === "trashed" && i.asset && assetIds.includes(i.asset.id) ? { ...i, state: "already" } : i));
    this.changed();
    for (const i of this.list) {
      if (!i.asset || !assetIds.includes(i.asset.id)) continue;
      Promise.resolve(this.o.arrived?.(i)).catch((e: { code?: string }) => this.set(i.id, { state: "failed", code: e.code ?? "network_error" }));
    }
  }

  /** Forgets what is over. */
  clear(which: Which = every): void {
    this.list = this.list.filter((i) => !isOver(i) || !which(i));
    this.changed();
  }

  totals(which: Which = every): Totals {
    const by: Totals["by"] = { waiting: 0, reading: 0, sending: 0, checking: 0, added: 0, already: 0, trashed: 0, failed: 0, cancelled: 0 };
    let [bytes, sent, over] = [0, 0, 0];
    const list = this.list.filter(which);
    for (const i of list) {
      by[i.state]++;
      if (i.state === "cancelled") continue;
      bytes += i.file.size;
      sent += isOver(i) ? i.file.size : i.state === "reading" ? 0 : i.bytes;
      if (isOver(i)) over++;
    }
    return { files: list.length - by.cancelled, over, bytes, sent, by };
  }
}
