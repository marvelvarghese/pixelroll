import type { NewUpload, PhotoAsset, PhotoUpload, UploadLinks } from "@saas/contracts/photos";
import { PixelRollError, type PhotoUploadsClient } from "@saas/sdk";
import { savableHasher } from "@saas/storage-adapters/saved-hash";

// Sending a large file (large-uploads design §2, §3), from a browser or the CLI.
//
//   const { asset } = await uploadFile(sdk.photoUploads, fileSource(file), { orgId, libraryId, onProgress });
//
// The bytes go straight to the person's storage where that takes them, and
// through PixelRoll where it does not: some storage needs PixelRoll's credential,
// and a bucket may not let a web page in. What has arrived is always asked, never
// remembered, so an upload that was cut off goes on by calling this again with the
// same file: in this tab, another one, or after a restart.

/** A file that can be read in pieces, as often as needed. */
export interface FileSource {
  name: string;
  /** Media type; may be empty. */
  type: string;
  size: number;
  /** ISO time it was made, if known. */
  takenAt?: string;
  slice(from: number, to: number): Promise<Blob | Uint8Array<ArrayBuffer>>;
}

/** A browser's `File`. */
export function fileSource(file: File): FileSource {
  return { name: file.name, type: file.type, size: file.size, takenAt: new Date(file.lastModified).toISOString(), slice: async (from, to) => file.slice(from, to) };
}

export type UploadPhase =
  /** Reading the file for its checksum. */
  | "reading"
  | "sending"
  /** Every byte is there; the storage's copy is being checked. */
  | "checking";

export interface UploadProgress {
  phase: UploadPhase;
  bytes: number;
  total: number;
  /** Set once there is one: enough to show or cancel it elsewhere. */
  uploadId: string | null;
  /** The bytes go to the storage itself, or through PixelRoll. */
  via: "direct" | "pixelroll" | null;
}

export interface UploadFileOptions {
  orgId: string;
  libraryId: string;
  /** What the file is, beyond its name, type and time. */
  about?: Pick<NewUpload, "folder" | "favourite" | "deviceId" | "deviceAssetId" | "liveVideoId">;
  /** SHA-1 in hex, when it is known already. */
  checksum?: string;
  /** Stops sending. The upload stays, and can be gone on with; `cancel` it to drop it. */
  signal?: AbortSignal;
  onProgress?: (p: UploadProgress) => void;
  /** Parts sent at once, where they may come in any order. */
  parallel?: number;
  /** `pixelroll` never sends to the storage itself. */
  via?: "auto" | "pixelroll";
  fetch?: typeof fetch;
  /** A faster SHA-1 than the one written in JavaScript, where there is one. */
  hasher?: () => { update(b: Uint8Array): void; digest(): string };
  sleep?: (ms: number) => Promise<void>;
}

export interface UploadedFile {
  asset: PhotoAsset;
  /** The library had this same file already. It may be in the trash: see `asset.trashedAt`. */
  duplicate: boolean;
}

const READ = 4 * 1024 * 1024;
/** Tries in a row that got nothing further. With the waits between them, about five minutes. */
const TRIES = 10;
/** Tries of the direct way, without one success, before it is taken to be closed. */
const DIRECT_TRIES = 2;
const LONGEST_WAIT = 60_000;

/** The storage's answer to a request that carried no credential. */
class StorageRefused extends Error {
  constructor(readonly status: number) {
    super(`The storage answered ${status}`);
  }
}

const bytesOf = async (b: Blob | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => (b instanceof Uint8Array ? b : new Uint8Array(await b.arrayBuffer()));

/** SHA-1 of the whole file, in hex, read a little at a time. */
export async function checksumOf(source: FileSource, opts: Pick<UploadFileOptions, "hasher" | "signal"> & { onBytes?: (n: number) => void } = {}): Promise<string> {
  const h = opts.hasher?.() ?? savableHasher("sha1");
  for (let at = 0; at < source.size; at += READ) {
    opts.signal?.throwIfAborted();
    const end = Math.min(source.size, at + READ);
    h.update(await bytesOf(await source.slice(at, end)));
    opts.onBytes?.(end);
  }
  return h.digest();
}

/** Whether trying again can help. What the API refuses for good is for the person to hear. */
function passing(err: unknown): boolean {
  if (!(err instanceof PixelRollError)) return true;
  if (err.status === 429 || err.status >= 500 || err.status === 408) return true;
  return ["upload_incomplete", "upload_offset_mismatch", "upload_superseded", "provider_rate_limited", "connection_tripped"].includes(err.code);
}

/** Waits, but not while the device is offline, and not once it is told to stop. */
async function pause(ms: number, opts: UploadFileOptions): Promise<void> {
  const { signal } = opts;
  signal?.throwIfAborted();
  const wait = opts.sleep ?? ((n: number) => new Promise<void>((r) => setTimeout(r, n)));
  await Promise.race([wait(ms), ...(signal ? [new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }))] : [])]);
  signal?.throwIfAborted();
  const g = globalThis as { navigator?: { onLine?: boolean }; addEventListener?: (t: string, f: () => void, o?: object) => void };
  if (g.navigator?.onLine === false && g.addEventListener) {
    await Promise.race([new Promise<void>((r) => g.addEventListener!("online", () => r(), { once: true })), ...(signal ? [new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }))] : [])]);
    signal?.throwIfAborted();
  }
}

/** It has ended, or has every byte: by another tab, or on the storage's side. How it stands says the rest. */
const over = (err: unknown): boolean => err instanceof PixelRollError && ["upload_complete", "upload_not_found", "upload_lost"].includes(err.code);

/** Sends a file, or goes on sending it, until it is a proven photo. */
export async function uploadFile(api: PhotoUploadsClient, source: FileSource, opts: UploadFileOptions): Promise<UploadedFile> {
  const checksum = opts.checksum ?? (await checksumOf(source, { ...opts, onBytes: (bytes) => opts.onProgress?.({ phase: "reading", bytes, total: source.size, uploadId: null, via: null }) }));
  try {
    return await sendFile(api, source, opts, checksum);
  } catch (err) {
    // Some storage keeps half an upload for a day only. It is sent anew, once.
    if (!(err instanceof UploadFailed && err.code === "upload_lost")) throw err;
    return sendFile(api, source, opts, checksum);
  }
}

async function sendFile(api: PhotoUploadsClient, source: FileSource, opts: UploadFileOptions, checksum: string): Promise<UploadedFile> {
  const { orgId, libraryId, signal } = opts;
  const request = signal ? { signal } : {};
  const at: UploadProgress = { phase: "reading", bytes: 0, total: source.size, uploadId: null, via: null };
  const tell = (p: Partial<UploadProgress>) => opts.onProgress?.({ ...Object.assign(at, p) });

  /** Asks the API, again if need be. */
  const ask = async <T>(call: () => Promise<T>): Promise<T> => {
    for (let tries = 1; ; tries++) {
      signal?.throwIfAborted();
      try {
        return await call();
      } catch (err) {
        signal?.throwIfAborted();
        if (!passing(err) || tries >= TRIES) throw err;
        await pause(Math.min(LONGEST_WAIT, 1000 * 2 ** (tries - 1)), opts);
      }
    }
  };

  const started = await ask(() => api.start(orgId, libraryId, { ...opts.about, filename: source.name, type: source.type, sizeBytes: source.size, checksum, ...(source.takenAt ? { takenAt: source.takenAt } : {}) }, request));
  if (started.duplicate) return { asset: started.asset, duplicate: true };

  let upload = started.upload;
  const { id } = upload;
  const mode = { direct: upload.direct && opts.via !== "pixelroll", proven: false, failures: 0 };
  tell({ phase: "sending", bytes: heldBytes(upload), uploadId: id });

  for (let tries = 0; upload.state === "open" && upload.receivedBytes < upload.sizeBytes; ) {
    signal?.throwIfAborted();
    const before = heldBytes(upload);
    tell({ via: mode.direct ? "direct" : "pixelroll" });
    let failed: unknown = null;
    try {
      if (mode.direct) await sendDirect(api, source, upload, opts, (bytes) => ((mode.proven = true), tell({ bytes })));
      else {
        const end = Math.min(upload.sizeBytes, upload.receivedBytes + upload.sendBytes);
        await api.send(orgId, id, upload.receivedBytes, await source.slice(upload.receivedBytes, end), request);
      }
    } catch (err) {
      signal?.throwIfAborted();
      if (!passing(err) && !over(err)) throw err;
      failed = err;
      // PixelRoll answers and the storage does not: a bucket closed to web pages looks like this.
      if (mode.direct && !mode.proven && !(err instanceof PixelRollError) && ++mode.failures >= DIRECT_TRIES) mode.direct = false;
      if (err instanceof PixelRollError && err.code === "direct_unsupported") mode.direct = false;
    }
    upload = await ask(() => api.get(orgId, id, request));
    tell({ bytes: heldBytes(upload) });
    tries = heldBytes(upload) > before ? 0 : tries + 1;
    if (tries >= TRIES) throw failed ?? new Error("The upload got no further");
    if (failed) await pause(Math.min(LONGEST_WAIT, 1000 * 2 ** Math.max(0, tries - 1)), opts);
  }

  tell({ phase: "checking", bytes: source.size });
  for (let wait = 1000; upload.state === "open" || upload.state === "checking"; ) {
    upload = upload.state === "open" ? await ask(() => api.complete(orgId, id, checksum, request)) : await ask(() => api.get(orgId, id, request));
    if (upload.state === "checking") {
      await pause(wait, opts);
      wait = Math.min(15_000, wait * 1.5);
    }
  }
  if (upload.state === "done" && upload.asset) return { asset: upload.asset, duplicate: upload.duplicate };
  throw new UploadFailed(upload);
}

/** The upload ended without a photo: `code` and `message` say why. Nothing of it is left on the storage. */
export class UploadFailed extends Error {
  readonly code: string;
  constructor(readonly upload: PhotoUpload) {
    super(upload.error?.message ?? (upload.state === "cancelled" ? "The upload was cancelled" : "The upload failed"));
    this.name = "UploadFailed";
    this.code = upload.error?.code ?? `upload_${upload.state}`;
  }
}

const count = (u: PhotoUpload) => Math.ceil(u.sizeBytes / u.partBytes);
const partEnd = (u: PhotoUpload, n: number) => Math.min(u.sizeBytes, n * u.partBytes);
const heldBytes = (u: PhotoUpload) => (u.parts ? u.parts.reduce((t, n) => t + partEnd(u, n) - (n - 1) * u.partBytes, 0) : u.receivedBytes);

/** Sends what is missing to the storage itself: all of it, or until something goes wrong. */
async function sendDirect(api: PhotoUploadsClient, source: FileSource, u: PhotoUpload, opts: UploadFileOptions, sent: (bytes: number) => void): Promise<void> {
  const { orgId, signal } = opts;
  const send = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const parallel = Math.max(1, opts.parallel ?? 4);
  const have = new Set(u.parts ?? []);
  const missing = Array.from({ length: count(u) }, (_, i) => i + 1).filter((n) => !have.has(n) && partEnd(u, n) > (u.parts ? 0 : u.receivedBytes));
  let bytes = heldBytes(u);

  const put = async (url: string, from: number, to: number, headers: Record<string, string> = {}): Promise<Response> => {
    // No credentials, and no headers but these: the address is all the storage needs.
    const init = { method: "PUT", headers, body: await source.slice(from, to), credentials: "omit" as const, referrerPolicy: "no-referrer" as const, ...(signal ? { signal } : {}) };
    const res = await send(url, init);
    if (!res.ok && res.status !== 308) {
      await res.body?.cancel().catch(() => undefined);
      throw new StorageRefused(res.status);
    }
    await res.body?.cancel().catch(() => undefined);
    return res;
  };

  let links: UploadLinks = await api.links(orgId, u.id, missing.slice(0, parallel * 2), signal ? { signal } : {});
  if (links.kind === "session") {
    const { url, sendBytes } = links;
    for (let from = u.receivedBytes; from < u.sizeBytes; ) {
      const to = Math.min(u.sizeBytes, from + sendBytes);
      const res = await put(url, from, to, { "content-range": `bytes ${from}-${to - 1}/${u.sizeBytes}` });
      // It may have taken less than it was sent. Where a page may not read that, the next answer tells.
      const took = /^bytes=0-(\d+)$/.exec(res.headers.get("range") ?? "");
      from = res.status === 308 && took ? Number(took[1]) + 1 : to;
      sent(from);
    }
    return;
  }

  let failed: unknown = null;
  for (let i = 0; i < missing.length && !failed; i += parallel * 2) {
    // Addresses are asked for as they are needed: on a slow line the last would be too old.
    if (i > 0) links = await api.links(orgId, u.id, missing.slice(i, i + parallel * 2), signal ? { signal } : {});
    if (links.kind !== "parts") return;
    const queue = [...links.parts];
    await Promise.all(
      Array.from({ length: parallel }, async () => {
        for (let next = queue.shift(); next && !failed; next = queue.shift()) {
          const from = (next.n - 1) * u.partBytes;
          const to = partEnd(u, next.n);
          try {
            await put(next.url, from, to);
            sent((bytes += to - from));
          } catch (err) {
            failed ??= err;
          }
        }
      }),
    );
  }
  if (failed) throw failed;
}
