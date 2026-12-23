import { hashOf } from "./hash.js";
import { checkKey, trimSlashes, underRoot } from "./http.js";
import type { OpenUpload, ResumableUploads } from "./resumable.js";
import {
  AdapterError,
  nameTaken,
  type AdapterCapabilities,
  type AdapterErrorCode,
  type FileEntry,
  type GetOptions,
  type ListOptions,
  type ListPage,
  type PutOptions,
  type Quota,
  type StorageAdapter,
  type StoredObject,
  type UploadOptions,
  type UploadSession,
} from "./types.js";

// A folder on somebody's machine at home, through the agent they run there
// (home-agent design §1, PXG-5). The adapter speaks to the agent over a link
// that storage-hub-worker gives it; what each kind of work means is written
// down in the agent (apps/agent/internal/folder/ops.go).
//
// The machine is not ours, so what the agent answers is looked at before it is
// used, and a machine that is away is `unavailable`: never "not found", which
// would read as a lost copy.

export type HomeAgentAnswer = { ok: true; value: unknown } | { ok: true; bytes: ReadableStream<Uint8Array>; sha256: string | null; value: unknown } | { ok: false; code: string; message: string };

export interface HomeAgentLink {
  work(op: string, args: Record<string, unknown>, opts?: { timeoutMs?: number; /** The most bytes the answer may have. */ maxBytes?: number; body?: { stream: Uint8Array; bytes: number; type?: string } }): Promise<HomeAgentAnswer>;
}

export interface HomeAgentConfig {
  link: HomeAgentLink;
  /** What the agent's user called the folder. */
  folder: string;
  /** PixelRoll's place in it. */
  rootPath?: string;
  label?: string;
}

/** The agent sends no more than this at once (contracts, AGENT_PIECE_BYTES). */
const PIECE = 8 * 1024 * 1024;
const PART = 16 * 1024 * 1024;

export const HOME_AGENT_CAPABILITIES: AdapterCapabilities = {
  checksumKind: "sha256",
  quotaApi: true,
  objectLock: false,
  presign: false,
  uploadSession: true,
  delta: false,
  maxPartBytes: PART,
  awayDays: 7,
  rateLimitHint: { requestsPerSecond: 20, concurrency: 4 },
};

const CODES: Record<string, [AdapterErrorCode, number]> = {
  not_found: ["not_found", 404],
  invalid: ["invalid", 400],
  conflict: ["conflict", 412],
  changed: ["conflict", 409],
  quota: ["quota", 507],
  refused: ["scope", 403],
  busy: ["throttled", 429],
  revoked: ["auth", 401],
};

interface Facts {
  size: number;
  modifiedAt: number;
  sha256: string | null;
}

/** A small thing is given a minute; bytes, the time that a slow line needs. */
const timeFor = (bytes: number) => Math.min(25 * 60_000, 60_000 + Math.ceil(bytes / 100));
/** A checksum that is not known means reading the file. */
const READING_MS = 10 * 60_000;
const FINISHING_MS = 25 * 60_000;

export class HomeAgentAdapter implements StorageAdapter {
  readonly provider = "home-agent";
  readonly label: string;
  readonly capabilities = HOME_AGENT_CAPABILITIES;
  private readonly root: string;

  constructor(private readonly c: HomeAgentConfig) {
    this.label = c.label ?? c.folder;
    this.root = trimSlashes(c.rootPath ?? "");
    if (this.root) checkKey(this.provider, this.root);
  }

  private fail(code: string, message: string): AdapterError {
    const [is, status] = CODES[code] ?? ["unavailable", 503];
    return new AdapterError(this.provider, status, message, { code: is, ...(code === "busy" ? { retryAfterMs: 1000 } : {}) });
  }

  private odd(what: string): AdapterError {
    return new AdapterError(this.provider, 502, `the agent's answer to ${what} makes no sense`, { code: "unavailable" });
  }

  private async ask(op: string, args: Record<string, unknown>, opts: { timeoutMs?: number; maxBytes?: number; body?: Uint8Array; type?: string } = {}): Promise<Exclude<HomeAgentAnswer, { ok: false }>> {
    const { body } = opts;
    const r = await this.c.link.work(op, { folder: this.c.folder, ...args }, {
      timeoutMs: opts.timeoutMs ?? timeFor(body?.byteLength ?? 0),
      ...(opts.maxBytes ? { maxBytes: opts.maxBytes } : {}),
      ...(body ? { body: { stream: body, bytes: body.byteLength, ...(opts.type ? { type: opts.type } : {}) } } : {}),
    });
    if (!r.ok) throw this.fail(r.code, r.message);
    return r;
  }

  /** The path of a key. */
  private at(key: string): string {
    checkKey(this.provider, key);
    return this.root ? `${this.root}/${key}` : key;
  }

  /** A path as `put` gave it, which must be one of ours. */
  private mine(path: string): string {
    checkKey(this.provider, path);
    if (underRoot(this.root, path) === null) throw new AdapterError(this.provider, 400, "not a path of this connection", { code: "invalid" });
    return path;
  }

  private facts(v: unknown, what: string): Facts {
    const f = v as Partial<Record<keyof Facts, unknown>> | null;
    if (!f || !Number.isSafeInteger(f.size) || (f.size as number) < 0 || !Number.isFinite(f.modifiedAt)) throw this.odd(what);
    return { size: f.size as number, modifiedAt: f.modifiedAt as number, sha256: typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256) ? f.sha256 : null };
  }

  private object(path: string, f: Facts): StoredObject {
    return { path, providerChecksum: f.sha256, checksumKind: "sha256", sizeBytes: f.size, modifiedAt: f.modifiedAt };
  }

  async put(key: string, body: Uint8Array, contentType: string, opts: PutOptions = {}): Promise<StoredObject> {
    const path = this.at(key);
    const sha256 = hashOf("sha256", body);
    const r = await this.ask("file.put", { path, sha256, ...(opts.exclusive ? { exclusive: true } : {}) }, { body, type: contentType }).catch((err: unknown) => {
      if (opts.exclusive && err instanceof AdapterError && err.code === "conflict") throw nameTaken(this.provider);
      throw err;
    });
    const f = this.facts(r.value, "put");
    if (f.size !== body.byteLength || f.sha256 !== sha256) throw this.odd("put");
    return this.object(path, f);
  }

  overwrite(path: string, body: Uint8Array, contentType: string): Promise<StoredObject> {
    return this.put(underRoot(this.root, this.mine(path))!, body, contentType);
  }

  async head(path: string): Promise<StoredObject | null> {
    this.mine(path);
    try {
      return this.object(path, this.facts((await this.ask("file.stat", { path, sum: true }, { timeoutMs: READING_MS })).value, "stat"));
    } catch (err) {
      return missing(err);
    }
  }

  find(key: string): Promise<StoredObject | null> {
    return this.head(this.at(key));
  }

  async delete(path: string): Promise<void> {
    await this.ask("file.delete", { path: this.mine(path) });
  }

  /** Gives a file another name on the machine; no bytes go anywhere. Null when it is not there. */
  async move(path: string, key: string): Promise<StoredObject | null> {
    const to = this.at(key);
    try {
      return this.object(to, this.facts((await this.ask("file.move", { path: this.mine(path), to })).value, "move"));
    } catch (err) {
      return missing(err);
    }
  }

  /** One piece of a file, whole and with the checksum the agent gave for it. */
  private async piece(path: string, offset: number, length: number, was: Facts | null): Promise<{ bytes: Uint8Array; facts: Facts }> {
    const r = await this.ask("file.read", { path, offset, length, ...(was ? { was: { size: was.size, modifiedAt: was.modifiedAt } } : {}) }, { timeoutMs: timeFor(length), maxBytes: length });
    if (!("bytes" in r)) throw this.odd("read");
    let bytes: Uint8Array;
    try {
      bytes = await upTo(r.bytes, length);
    } catch {
      throw new AdapterError(this.provider, 503, "the agent's connection was cut", { code: "unavailable" });
    }
    const facts = this.facts(r.value, "read");
    const want = Math.max(0, Math.min(length, facts.size - offset));
    if (bytes.byteLength !== want || hashOf("sha256", bytes) !== r.sha256) throw new AdapterError(this.provider, 502, "the bytes did not arrive as the agent sent them", { code: "unavailable" });
    return { bytes, facts };
  }

  /** The same, tried again for a while: a connection that was cut is often back in seconds, and a reader would have to start from the beginning. */
  private async insist(path: string, offset: number, length: number, was: Facts): Promise<Uint8Array> {
    for (let wait = 500; ; wait *= 2) {
      try {
        return (await this.piece(path, offset, length, was)).bytes;
      } catch (err) {
        if (!(err instanceof AdapterError) || (err.code !== "unavailable" && err.code !== "throttled") || wait > 16_000) throw err;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  async get(path: string, opts: GetOptions = {}): Promise<Response | null> {
    this.mine(path);
    const from = opts.range?.offset ?? 0;
    const asked = opts.range?.length ?? Number.POSITIVE_INFINITY;
    if (!Number.isSafeInteger(from) || from < 0 || asked < 1) throw new RangeError("range needs an offset >= 0 and a length >= 1");
    let first: { bytes: Uint8Array; facts: Facts };
    try {
      first = await this.piece(path, from, Math.min(PIECE, asked), null);
    } catch (err) {
      return missing(err);
    }
    const { facts } = first;
    if (opts.range && from >= facts.size) throw new AdapterError(this.provider, 416, "the file ends before that", { code: "invalid" });
    const end = Math.min(facts.size, from + asked);
    let at = from + first.bytes.byteLength;
    // One piece is asked for ahead, so that the line to the machine is not idle while one is used.
    let next: Promise<Uint8Array> | null = null;
    const ahead = () => {
      if (at >= end) return (next = null);
      next = this.insist(path, at, Math.min(PIECE, end - at), facts);
      next.catch(() => undefined);
      at += Math.min(PIECE, end - at);
      return next;
    };
    const body = new ReadableStream<Uint8Array>(
      {
        start: (ctl) => {
          if (first.bytes.byteLength) ctl.enqueue(first.bytes);
          if (at >= end) ctl.close();
        },
        pull: async (ctl) => {
          const now = next ?? ahead();
          if (!now) return;
          // The first pull waits for the second piece only; from then on one is under way.
          const bytes = await now;
          ahead();
          ctl.enqueue(bytes);
          if (!next) ctl.close();
        },
      },
      { highWaterMark: 1 },
    );
    return new Response(body, { status: opts.range ? 206 : 200, headers: { "content-type": "application/octet-stream", "content-length": String(end - from) } });
  }

  async list(opts: ListOptions = {}): Promise<ListPage> {
    const base = this.root ? `${this.root}/` : "";
    const r = await this.ask("file.list", { prefix: base + (opts.prefix ?? ""), cursor: opts.cursor ?? "", limit: opts.limit ?? 1000 });
    const v = r.value as { entries?: unknown; cursor?: unknown } | null;
    if (!Array.isArray(v?.entries)) throw this.odd("list");
    const entries = v.entries.map((e: { path?: unknown }): FileEntry => {
      const name = typeof e?.path === "string" ? underRoot(this.root, e.path) : null;
      if (!name) throw this.odd("list");
      return { ...this.object(e.path as string, this.facts(e, "list")), name };
    });
    const cursor = typeof v.cursor === "string" && v.cursor ? v.cursor : null;
    // A page that leads to itself would be read for ever.
    if (cursor !== null && (cursor === opts.cursor || entries.length === 0)) throw this.odd("list");
    return { entries, cursor };
  }

  /**
   * Which folder it is, and which others of PixelRoll's it lies in: from a file
   * the agent keeps there, so they are the same through any machine or protocol.
   */
  async folderIds(): Promise<string[]> {
    const v = (await this.ask("folder.quota", {})).value as { ids?: unknown } | null;
    return Array.isArray(v?.ids) ? v.ids.filter((x): x is string => typeof x === "string" && /^[0-9a-f]{32}$/.test(x)).slice(0, 10) : [];
  }

  /** Of the whole disk, whoever fills it. */
  async quota(): Promise<Quota | null> {
    const v = (await this.ask("folder.quota", {})).value as { usedBytes?: unknown; totalBytes?: unknown } | null;
    const n = (x: unknown) => (Number.isSafeInteger(x) && (x as number) >= 0 ? (x as number) : null);
    return { usedBytes: n(v?.usedBytes), totalBytes: n(v?.totalBytes) || null };
  }

  private async openPart(path: string, size: number, exclusive: boolean): Promise<string> {
    if (exclusive && (await this.head(path))) throw nameTaken(this.provider);
    const v = (await this.ask("part.open", { path, size })).value as { part?: unknown } | null;
    if (typeof v?.part !== "string" || !/^[0-9a-f]{32}$/.test(v.part)) throw this.odd("open");
    return v.part;
  }

  private async writePart(path: string, part: string, offset: number, bytes: Uint8Array): Promise<void> {
    await this.ask("part.write", { path, part, offset, sha256: hashOf("sha256", bytes) }, { body: bytes });
  }

  private async finishPart(path: string, part: string, size: number, sha256: string | null, exclusive: boolean): Promise<StoredObject> {
    try {
      const f = this.facts((await this.ask("part.finish", { path, part, size, ...(sha256 ? { sha256 } : {}), ...(exclusive ? { exclusive } : {}) }, { timeoutMs: FINISHING_MS })).value, "finish");
      if (f.size !== size || (sha256 && f.sha256 && f.sha256 !== sha256)) throw this.odd("finish");
      return this.object(path, f);
    } catch (err) {
      // Neither the parts nor the file: it was dropped.
      if (err instanceof AdapterError && err.code === "not_found") throw new AdapterError(this.provider, 400, "the upload is not there any more", { code: "invalid" });
      throw err;
    }
  }

  async startUpload(key: string, opts: UploadOptions): Promise<UploadSession> {
    const path = this.at(key);
    const exclusive = opts.exclusive === true;
    const part = await this.openPart(path, opts.sizeBytes, exclusive);
    let at = 0;
    return {
      partBytes: PART,
      write: async (bytes) => {
        await this.writePart(path, part, at, bytes);
        at += bytes.byteLength;
      },
      complete: () => this.finishPart(path, part, opts.sizeBytes, opts.sha256 ?? null, exclusive),
      abort: async () => void (await this.ask("part.drop", { path, part })),
    };
  }

  readonly resumable: ResumableUploads = {
    maxBytes: 1024 ** 4,
    open: async (key, opts) => ({
      key, sizeBytes: opts.sizeBytes, contentType: opts.contentType, partBytes: PART,
      ref: { part: await this.openPart(this.at(key), opts.sizeBytes, opts.exclusive === true) },
      ...(opts.exclusive ? { exclusive: true } : {}),
    }),
    append: async (u, offset, bytes) => {
      await this.writePart(this.at(u.key), u.ref.part!, offset, bytes);
      return u;
    },
    held: async (u: OpenUpload) => {
      const v = (await this.ask("part.held", { path: this.at(u.key), part: u.ref.part!, size: u.sizeBytes })).value as { held?: unknown } | null;
      if (!Number.isSafeInteger(v?.held)) throw this.odd("held");
      const held = v!.held as number;
      if (held < 0) return null;
      // A part that was cut off in the middle is sent again whole.
      return { bytes: held >= u.sizeBytes ? u.sizeBytes : Math.floor(held / u.partBytes) * u.partBytes, parts: null };
    },
    finish: (u, sums) => this.finishPart(this.at(u.key), u.ref.part!, u.sizeBytes, sums?.own ?? null, u.exclusive === true),
    cancel: async (u) => {
      const path = this.at(u.key);
      await this.ask("part.drop", { path, part: u.ref.part! });
      if (!u.exclusive) await this.delete(path);
    },
  };
}

/** All of a stream, of which no more than `most` bytes are kept in memory. */
async function upTo(stream: ReadableStream<Uint8Array>, most: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let n = 0;
  const from = stream.getReader();
  for (let r = await from.read(); !r.done; r = await from.read()) {
    parts.push(r.value);
    if ((n += r.value.byteLength) > most) {
      await from.cancel().catch(() => undefined);
      throw new Error("more bytes than were asked for");
    }
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return all;
}

function missing(err: unknown): null {
  if (err instanceof AdapterError && err.code === "not_found") return null;
  throw err;
}
