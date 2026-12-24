import { DurableObject } from "cloudflare:workers";
import { contextForTenant, indexScope, type TenantContext } from "@saas/photos-db";
import {
  AdapterError, hasherFor, isOurs, LEFT_THERE, partCount, provesContent, restoreHasher, savableHasher,
  type ChecksumKind, type DirectLinks, type OpenUpload, type ResumableUploads, type SavableHasher, type SavableKind, type StorageAdapter, type StoredObject,
} from "@saas/storage-adapters";
import { CustodyError } from "./custody.js";
import type { Env } from "./env.js";
import { PRIORITY } from "./governor.js";
import { connectionAdapter } from "./objects.js";
import { ledgerFor } from "./pool-ledger.js";
import { DEFAULT_POOL } from "./placement.js";
import { landed } from "./space.js";

// The UploadSession Durable Object (large-uploads design §1): one per large
// upload, addressed `<tenant_id>:<upload_id>`. It holds the provider's handle on
// the upload, which is a secret, and is the only thing that writes to it.
//
// Bytes come one of two ways: straight from the person's client to the provider,
// at addresses this hands out, or through here, a part at a time. Either way
// the file counts only once this has proven what the provider holds: its size,
// and its checksum, worked out from the bytes or by the provider itself. What
// the client says is compared with that, and never taken for it.
//
// A third way has no client: the object fetches a file that is on another of the
// workspace's connections (`source`), over as many alarms as it takes. A camera
// folder is read that way (PXU-8).
//
// Everything is stored after each part, so the object may stop anywhere.
//
// Providers take whole parts. A client of the resumable-upload draft may stop at
// any byte, and is promised that what was taken stays taken; what is left over,
// less than one part, is then kept here until the rest of its part comes or the
// upload ends. It is the only piece of anyone's file PixelRoll ever keeps.

export type UploadPhase =
  /** Taking bytes. */
  | "open"
  /** All bytes are there; the file is being put together and checked. */
  | "checking"
  /** Proven. It waits for the photo that names it to be recorded. */
  | "stored"
  /** Given up, with nothing left behind. */
  | "failed";

export interface ProvenFile {
  path: string;
  providerChecksum: string | null;
  checksumKind: ChecksumKind;
  sizeBytes: number;
  sha1: string;
  sha256: string | null;
}

export interface UploadStatus {
  phase: UploadPhase;
  sizeBytes: number;
  partBytes: number;
  /** Bytes held from the start, without a gap. */
  receivedBytes: number;
  /** Where parts may come in any order, the ones that are there. */
  parts: number[] | null;
  /** The client may send the bytes to the provider itself. */
  direct: boolean;
  /** What to send through here at a time: whole parts, and no more than one request may hold. */
  sendBytes: number;
  expiresAt: number;
  error: { code: string; message: string } | null;
  file: ProvenFile | null;
  /** It was given up, and a file stays under its name that may be somebody else's. */
  left?: boolean;
}

export type UploadOp =
  | { op: "open"; who: { tenantId: string; connectionId: string }; key: string; sizeBytes: number; contentType: string; reservationId: string | null; origin?: string; source?: { connectionId: string; ref: string }; exclusive?: boolean; other?: boolean; background?: boolean }
  /** `quiet`: stops a request that is still writing first, so that the answer stays true. */
  | { op: "status"; quiet?: boolean }
  | { op: "links"; parts: number[] }
  | { op: "complete"; sha1: string | null }
  | { op: "drop" }
  | { op: "forget" };

/**
 * What to do with bytes that are held already, and with a part that does not
 * come whole. `skip`: skip them, and drop it. `keep`: skip them, and keep it.
 * `exact`: the very next byte or a refusal, and keep it.
 */
export type AppendMode = "skip" | "keep" | "exact";

interface Hashes {
  sha1: string;
  sha256: string;
  /** In the provider's own kind, where it has one. */
  own: string | null;
}

/** What a file was when it was first looked at. Another one by the end means that what was fetched is of neither. */
interface Source {
  connectionId: string;
  ref: string;
  seen: { checksum: string | null; modifiedAt: number | null } | null;
}

interface Saved {
  who: { tenantId: string; connectionId: string };
  /** Where the bytes are fetched from; null when a client sends them. */
  source: Source | null;
  phase: UploadPhase;
  upload: OpenUpload;
  /** Bytes from the start that the provider holds, as far as this knows. */
  offset: number;
  /** Bytes after them that are kept here (`tail:…`), less than a part. */
  tail: number;
  /** Hash states over those bytes; null once some went past us. */
  hashes: Hashes | null;
  /** Addresses were given out, so the provider may hold more than this knows. */
  linked: boolean;
  direct: boolean;
  /** Nobody waits for it: a person's own uploads go first (PXM-3). */
  background?: boolean;
  /**
   * The space, from the start until the upload has ended: only a file that is
   * somebody's (a photo's, or a copy a person asked for) counts as used, and
   * whoever counts the photos' files meanwhile sees that one is on its way.
   */
  reservationId: string | null;
  reservedUntil: number;
  /** It becomes a file of its own here, not a photo's copy. */
  other: boolean;
  claimed: string | null;
  /** Nothing had its name when it was about to be put together, so what is there after that is this. For `exclusive` uploads. */
  publishing: boolean;
  /** Asked for a second time, so what has the name may be this or what somebody put there in between. Its bytes say; it is never deleted. */
  unsure?: boolean;
  stored: StoredObject | null;
  /** How far reading back got, for a file that takes several runs. */
  read: { at: number; hashes: Hashes } | null;
  file: ProvenFile | null;
  error: UploadStatus["error"];
  /** A proven file under a name that is not ours alone, to be taken away if it is still that file. */
  remove: StoredObject | null;
  left?: boolean;
  /** The provider still has something to take away. */
  untidy: boolean;
  attempts: number;
  expiresAt: number;
}

/** Large-uploads README, decision 2; Cloudflare takes 100 MB in one request. */
const SEND_BYTES = 50 * 1024 ** 2;
/** The left-over of a part is stored in pieces of this size: a value may hold 2 MB. */
const TAIL_PIECE = 1024 ** 2;
const KEY = "upload";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A day less than the week after which R2, Drive and Dropbox forget an upload. */
export const UPLOAD_DAYS = 6;
/** A proven file that no photo came to name is taken away after this. */
const UNCLAIMED_MS = 7 * DAY;
/** How long to reserve an upload's space: longer than one can last, from its start until nobody has come for it. */
export const RESERVED_MS = (UPLOAD_DAYS + 9) * DAY;
const ATTEMPTS = 12;
/** One answer waits this long for the check; after that the client asks again. */
const PATIENCE_MS = 20_000;
/** Reading back: a file up to this is hashed in one run, natively. */
const ONE_RUN = 4 * 1024 ** 3;
/** A larger one goes this far in each run, with hashes that can be saved. */
const A_RUN = 512 * 1024 ** 2;
const READ_AT_ONCE = 32 * 1024 ** 2;
/** Reading stops after this long and goes on in another run: an alarm may take 15 minutes, all told. */
const RUN_MS = 8 * MINUTE;
/** Parts fetched in one run: each is some six requests, of the 1,000 an invocation may make. */
const PULL_PARTS = 120;
/** When a run that was cut off, and could not say so, is taken up again. */
const RUN_OVER_MS = 20 * MINUTE;
/** Longer than a run, so no credential ends in the middle of one. */
const LIFE_SECONDS = 20 * 60;

/** Said to the client, in our words. */
export class UploadError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const savable = (k: ChecksumKind): SavableKind | null => (k === "etag" ? null : k);

class Hashing {
  private constructor(
    private readonly sha1: SavableHasher,
    private readonly sha256: SavableHasher,
    private readonly own: SavableHasher | null,
  ) {}
  static start(kind: ChecksumKind): Hashing {
    const own = savable(kind);
    return new Hashing(savableHasher("sha1"), savableHasher("sha256"), own && savableHasher(own));
  }
  static from(kind: ChecksumKind, h: Hashes): Hashing {
    const own = savable(kind);
    return new Hashing(restoreHasher("sha1", h.sha1), restoreHasher("sha256", h.sha256), own && h.own !== null ? restoreHasher(own, h.own) : null);
  }
  update(b: Uint8Array): void {
    this.sha1.update(b);
    this.sha256.update(b);
    this.own?.update(b);
  }
  save(): Hashes {
    return { sha1: this.sha1.save(), sha256: this.sha256.save(), own: this.own?.save() ?? null };
  }
  digests(): Hashes {
    return { sha1: this.sha1.digest(), sha256: this.sha256.digest(), own: this.own?.digest() ?? null };
  }
}

export class UploadSession extends DurableObject<Env> {
  private memory: Saved | null = null;
  private running: Promise<void> | null = null;
  /** The request whose bytes are being written, and how to stop it. */
  private writing: { done: Promise<unknown>; stop: () => void } | null = null;
  private turn = 0;
  /** Set while the object is asked to stop fetching. */
  private halt = false;

  private async load(): Promise<Saved | null> {
    const saved = this.memory ?? (await this.ctx.storage.get<Saved>(KEY)) ?? null;
    return (this.memory ??= saved);
  }

  private save(): Promise<void> {
    return this.ctx.storage.put(KEY, this.memory);
  }

  private async need(): Promise<Saved> {
    const s = await this.load();
    if (!s) throw new UploadError(404, "upload_not_found", "No such upload");
    return s;
  }

  async fetch(request: Request): Promise<Response> {
    try {
      if (request.method === "DELETE") return await this.end(new URL(request.url).searchParams.get("files") === "delete");
      if (request.method === "PUT") {
        const q = new URL(request.url).searchParams;
        return Response.json({ data: await this.append(await this.need(), Number(q.get("offset")), (q.get("mode") ?? "skip") as AppendMode, request.body) });
      }
      const data = await this.answer((await request.json()) as UploadOp);
      return Response.json({ data });
    } catch (err) {
      await this.heard(err);
      return Response.json({ error: said(err) }, { status: err instanceof UploadError ? err.status : err instanceof CustodyError ? err.status : 502 });
    }
  }

  private async answer(op: UploadOp): Promise<UploadStatus | DirectLinks | null> {
    switch (op.op) {
      case "open":
        return this.open(op);
      case "status": {
        const s = await this.need();
        if (op.quiet) {
          this.turn++;
          await this.quiet();
        }
        return this.status(s);
      }
      case "links":
        return this.links(await this.need(), op.parts);
      case "complete":
        return this.complete(await this.need(), op.sha1);
      case "drop": {
        const s = await this.load();
        if (s) await this.drop(s);
        return this.memory && this.view(this.memory, null);
      }
      case "forget": {
        // The photo is recorded: the file is its own now.
        const s = await this.load();
        if (s) await this.letGo(s);
        return null;
      }
    }
  }

  /** The file stays, and its bytes count as used. Counted before this forgets which they are: a second time finds no reservation. */
  private async letGo(s: Saved): Promise<void> {
    if (s.reservationId && s.phase === "stored") {
      await landed(this.env, await this.context(s), { reservationId: s.reservationId, bytes: s.upload.sizeBytes, other: s.other, ...(Date.now() >= s.reservedUntil ? { connectionId: s.who.connectionId } : {}) });
    }
    this.memory = null;
    await this.ctx.storage.deleteAll();
  }

  /** The provider has no room, whatever its last reading said: believed until there is a new one. */
  private async heard(err: unknown): Promise<void> {
    const s = this.memory;
    if (!s || !this.env.POOL_LEDGER || !(err instanceof AdapterError) || err.code !== "quota") return;
    await ledgerFor(this.env.POOL_LEDGER, s.who.tenantId, DEFAULT_POOL).call({ op: "full", connectionId: s.who.connectionId }).catch(() => undefined);
  }

  private async context(s: Saved): Promise<TenantContext> {
    const ctx = await contextForTenant(this.env, s.who.tenantId, "internal:upload-session");
    if (!ctx) throw new UploadError(404, "tenant_not_found", "No such tenant");
    return ctx;
  }

  private async provider(s: Saved): Promise<{ adapter: StorageAdapter; uploads: ResumableUploads }> {
    const { adapter } = await connectionAdapter(this.env, await this.context(s), s.who.connectionId, `upload_${s.upload.key.split("/").pop()}`, { minSeconds: LIFE_SECONDS, ...(s.background ? { priority: PRIORITY.background } : {}) });
    if (!adapter.resumable) throw new UploadError(409, "large_upload_unsupported", "This storage takes no large uploads");
    return { adapter, uploads: adapter.resumable };
  }

  private async open(op: Extract<UploadOp, { op: "open" }>): Promise<UploadStatus> {
    if (await this.load()) throw new UploadError(409, "conflict", "This upload is open already");
    const ctx = await contextForTenant(this.env, op.who.tenantId, "internal:upload-session");
    if (!ctx) throw new UploadError(404, "tenant_not_found", "No such tenant");
    const { adapter } = await connectionAdapter(this.env, ctx, op.who.connectionId, "upload_open", op.background ? { priority: PRIORITY.background } : {});
    if (!adapter.resumable || op.sizeBytes > adapter.resumable.maxBytes) throw tooLarge(adapter.resumable?.maxBytes);
    const only = op.exclusive ? { exclusive: true } : {};
    const upload = { ...(await adapter.resumable.open(op.key, { sizeBytes: op.sizeBytes, contentType: op.contentType, ...(op.origin ? { origin: op.origin } : {}), ...only }).catch(largest)), ...only };
    this.memory = {
      who: op.who, source: op.source ? { connectionId: op.source.connectionId, ref: op.source.ref, seen: null } : null, phase: "open", upload, offset: 0, tail: 0, hashes: Hashing.start(adapter.capabilities.checksumKind).save(), linked: false, direct: Boolean(adapter.resumable.links) && !op.source,
      ...(op.background ? { background: true } : {}), reservationId: op.reservationId, reservedUntil: Date.now() + RESERVED_MS, other: op.other === true, claimed: null, publishing: false, stored: null, remove: null, read: null, file: null, error: null, untidy: true, attempts: 0, expiresAt: Date.now() + UPLOAD_DAYS * DAY,
    };
    await this.save();
    await this.ctx.storage.setAlarm(op.source ? Date.now() : this.memory.expiresAt);
    return this.view(this.memory, null);
  }

  private view(s: Saved, parts: number[] | null): UploadStatus {
    return {
      phase: s.phase, sizeBytes: s.upload.sizeBytes, partBytes: s.upload.partBytes, receivedBytes: s.phase === "open" ? s.offset + s.tail : s.phase === "failed" ? 0 : s.upload.sizeBytes,
      parts, direct: s.direct, sendBytes: Math.max(1, Math.floor(SEND_BYTES / s.upload.partBytes)) * s.upload.partBytes, expiresAt: s.expiresAt, error: s.error, file: s.file, ...(s.left ? { left: true } : {}),
    };
  }

  private async status(s: Saved): Promise<UploadStatus> {
    if (s.phase !== "open" || !s.linked) return this.view(s, null);
    return this.view(s, await this.look(s));
  }

  /**
   * Asks the provider how much it holds. What went past us can only be known this
   * way. The answer may be older than what a request has written meanwhile, and
   * moving that request's place would put its next part in the wrong one: only
   * the `writer` itself may act on it while there is one.
   */
  private async look(s: Saved, writer?: ResumableUploads): Promise<number[] | null> {
    const was = s.offset;
    const held = await (writer ?? (await this.provider(s)).uploads).held(s.upload);
    if (s.phase !== "open") return null;
    if (!writer && (this.writing || s.offset !== was)) return held?.parts ?? null;
    if (held === null) {
      await this.giveUp(s, "upload_lost", "The storage provider no longer has this upload; start it again");
      return null;
    }
    // Whole parts: the rest of one is sent again.
    const { sizeBytes, partBytes } = s.upload;
    const whole = held.bytes >= sizeBytes ? sizeBytes : held.bytes - (held.bytes % partBytes);
    // More than this knows of, where nobody else can have sent it: an answer that
    // was lost. That part is asked for again, so that the hashes stay whole.
    if (whole < s.offset && s.source) {
      // The hashes of what was read from the source go with the bytes, and without them nothing says that the copy is the source.
      await this.giveUp(s, "upload_lost", "The storage provider lost a part of this file; start it again");
      return null;
    }
    if (whole < s.offset || (whole > s.offset && s.linked)) {
      s.offset = whole;
      s.tail = 0;
      s.hashes = null;
      await this.save();
    }
    return held.parts;
  }

  private async links(s: Saved, parts: number[]): Promise<DirectLinks> {
    if (s.phase !== "open") throw notOpen(s);
    if (s.source) throw fetching();
    const { uploads } = await this.provider(s);
    if (!s.direct || !uploads.links) throw new UploadError(409, "direct_unsupported", "Send the bytes to PixelRoll: this storage takes none from elsewhere");
    if (parts.some((n) => n > partCount(s.upload))) throw new UploadError(400, "validation_failed", `This upload has ${partCount(s.upload)} parts`);
    if (!s.linked) {
      s.linked = true;
      await this.save();
    }
    return uploads.links(s.upload, parts);
  }

  /** Stops the request that is writing, and waits until its last part is through or dropped. */
  private async quiet(): Promise<void> {
    while (this.writing) {
      this.writing.stop();
      await this.writing.done.catch(() => undefined);
    }
  }

  /**
   * Bytes through here, from `offset` on. The newest request wins: a client
   * that lost its connection comes back while the old request still waits for
   * bytes that will never come.
   */
  private async append(s: Saved, offset: number, mode: AppendMode, body: ReadableStream<Uint8Array> | null): Promise<UploadStatus> {
    if (s.source) {
      await body?.cancel().catch(() => undefined);
      throw s.phase === "open" ? fetching() : notOpen(s);
    }
    const mine = ++this.turn;
    await this.quiet();
    if (mine !== this.turn) {
      await body?.cancel().catch(() => undefined);
      throw new UploadError(409, "upload_superseded", "A later request took this upload over");
    }
    const reader = (body ?? new Blob([]).stream()).getReader() as ReadableStreamDefaultReader<Uint8Array>;
    let stopped = false;
    const stop = () => {
      stopped = true;
      reader.cancel().catch(() => undefined);
    };
    const done = this.receive(s, offset, mode, reader, () => stopped).finally(() => {
      this.writing = null;
      // What was not read is not wanted; the client hears the answer either way.
      reader.cancel().catch(() => undefined);
    });
    this.writing = { done, stop };
    await done;
    return this.view(s, null);
  }

  private async receive(s: Saved, offset: number, mode: AppendMode, reader: ReadableStreamDefaultReader<Uint8Array>, stopped: () => boolean): Promise<void> {
    if (s.phase !== "open") throw notOpen(s);
    const { adapter, uploads } = await this.provider(s);
    // Parts a browser sent by itself count too.
    if (s.linked) await this.look(s, uploads);
    if ((s.phase as UploadPhase) !== "open") throw notOpen(s);
    const next = s.offset + s.tail;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > next || (mode === "exact" && offset !== next)) {
      throw new UploadError(409, "upload_offset_mismatch", `The next byte is ${next}`, { receivedBytes: next });
    }
    const { sizeBytes, partBytes } = s.upload;
    const hashing = s.hashes ? Hashing.from(adapter.capabilities.checksumKind, s.hashes) : null;
    let skip = next - offset;
    // One part at a time is held in memory, and is sent on before more is read.
    let part = new Uint8Array(Math.min(partBytes, sizeBytes - s.offset));
    let filled = await this.loadTail(s, part);
    for (;;) {
      let got: ReadableStreamReadResult<Uint8Array>;
      try {
        got = await reader.read();
      } catch (err) {
        if (mode !== "skip") await this.keepTail(s, part, filled);
        throw err;
      }
      const { done, value } = got;
      if (done || stopped()) {
        // The rest of a part that did not come whole is kept, or asked for again.
        if (mode !== "skip") await this.keepTail(s, part, filled);
        if (stopped()) throw new UploadError(409, "upload_superseded", "A later request took this upload over");
        return;
      }
      let at = Math.min(skip, value.byteLength);
      skip -= at;
      while (at < value.byteLength) {
        if (s.offset === sizeBytes) throw new UploadError(400, "upload_too_long", `This file was said to have ${sizeBytes} bytes, and more came`);
        const n = Math.min(part.byteLength - filled, value.byteLength - at);
        part.set(value.subarray(at, at + n), filled);
        filled += n;
        at += n;
        if (filled < part.byteLength) continue;
        await this.put(s, uploads, hashing, part);
        part = new Uint8Array(Math.min(partBytes, sizeBytes - s.offset));
        filled = 0;
        if (stopped()) throw new UploadError(409, "upload_superseded", "A later request took this upload over");
      }
    }
  }

  /** The next part, to the provider and into the hashes; written down when it is there. */
  private async put(s: Saved, uploads: ResumableUploads, hashing: Hashing | null, part: Uint8Array): Promise<void> {
    s.upload = await uploads.append(s.upload, s.offset, part).catch((err: unknown) => this.refused(s, uploads, err));
    hashing?.update(part);
    s.offset += part.byteLength;
    s.hashes = hashing?.save() ?? null;
    await this.dropTail(s);
  }

  /** Fetches from the source for as long as one run may take; the next goes on. */
  private async pull(s: Saved, source: Source): Promise<void> {
    s.attempts++;
    if (s.attempts > ATTEMPTS) return this.giveUp(s, "storage_unavailable", "The storage did not answer for too long");
    await this.save();
    try {
      const { adapter: from } = await connectionAdapter(this.env, await this.context(s), source.connectionId, "upload_pull", { minSeconds: LIFE_SECONDS, priority: PRIORITY.background });
      const now = await from.head(source.ref);
      if (!now) throw new UploadError(410, "source_gone", "The file is no longer there");
      source.seen ??= { checksum: now.providerChecksum, modifiedAt: now.modifiedAt ?? null };
      if (now.sizeBytes !== s.upload.sizeBytes || now.providerChecksum !== source.seen.checksum || (now.modifiedAt ?? null) !== source.seen.modifiedAt) {
        throw new UploadError(409, "source_changed", "The file was changed while it was being fetched");
      }
      const { sizeBytes, partBytes } = s.upload;
      if (s.offset === sizeBytes) {
        s.phase = "checking";
        s.attempts = 0;
        await this.save();
        return this.ctx.storage.setAlarm(Date.now());
      }
      const { adapter, uploads } = await this.provider(s);
      const hashing = s.hashes ? Hashing.from(adapter.capabilities.checksumKind, s.hashes) : null;
      const end = Date.now() + RUN_MS;
      for (let n = 0; n < PULL_PARTS && s.offset < sizeBytes && Date.now() < end && !this.halt; n++) {
        const length = Math.min(partBytes, sizeBytes - s.offset);
        const res = await from.get(source.ref, { range: { offset: s.offset, length } });
        if (!res) throw new UploadError(410, "source_gone", "The file is no longer there");
        const part = new Uint8Array(await res.arrayBuffer());
        if (part.byteLength !== length) throw new AdapterError(from.provider, 502, `read ${part.byteLength} of ${length} bytes`, { code: "unavailable" });
        await this.put(s, uploads, hashing, part);
        s.attempts = 0;
      }
      // Looked at once more at the start of the next run, when every byte is there too.
      await this.save();
      await this.ctx.storage.setAlarm(Date.now());
    } catch (err) {
      if (s.phase !== "open") return;
      if (err instanceof UploadError) return this.giveUp(s, err.code, err.message);
      if (s.upload.exclusive && err instanceof AdapterError && err.code === "conflict") return this.giveUp(s, nameTaken().code, nameTaken().message);
      await this.heard(err);
      console.warn(JSON.stringify({ level: "warn", msg: "storage.upload_pull_failed", upload: this.ctx.id?.name ?? null, tenantId: s.who.tenantId, connectionId: source.connectionId, attempt: s.attempts, code: err instanceof AdapterError || err instanceof CustodyError ? err.code : err instanceof Error ? err.name : "unknown" }));
      await this.save();
      await this.ctx.storage.setAlarm(Date.now() + Math.min(6 * 60 * MINUTE, MINUTE * 2 ** (s.attempts - 1)));
    }
  }

  private async loadTail(s: Saved, part: Uint8Array): Promise<number> {
    for (let at = 0; at < s.tail; at += TAIL_PIECE) {
      const piece = await this.ctx.storage.get<Uint8Array>(`tail:${at / TAIL_PIECE}`);
      if (!piece) throw new UploadError(500, "internal_error", "A part of this upload was lost here");
      part.set(piece, at);
    }
    return s.tail;
  }

  private async keepTail(s: Saved, part: Uint8Array, filled: number): Promise<void> {
    if (filled === s.tail) return;
    const pieces: Record<string, Uint8Array | Saved> = {};
    // Only what is new: earlier pieces that are full stay as they are.
    for (let at = s.tail - (s.tail % TAIL_PIECE); at < filled; at += TAIL_PIECE) pieces[`tail:${at / TAIL_PIECE}`] = part.slice(at, Math.min(filled, at + TAIL_PIECE));
    s.tail = filled;
    // Together with the state that counts them.
    await this.ctx.storage.put({ ...pieces, [KEY]: s });
  }

  /** Its part is with the provider now. Written down before the pieces go: the other way round, a break in between would leave a count of pieces that are not there. */
  private async dropTail(s: Saved): Promise<void> {
    const keys = Array.from({ length: Math.ceil(s.tail / TAIL_PIECE) }, (_, i) => `tail:${i}`);
    s.tail = 0;
    await this.save();
    if (keys.length) await this.ctx.storage.delete(keys);
  }

  /** A part was not taken. The provider may have forgotten the upload, or some of it: then that is known from here on. */
  private async refused(s: Saved, uploads: ResumableUploads, err: unknown): Promise<never> {
    if (err instanceof AdapterError && ["not_found", "conflict", "invalid", "unavailable"].includes(err.code)) {
      await this.look(s, uploads).catch(() => undefined);
      if (s.phase !== "open") throw notOpen(s);
    }
    throw err;
  }

  /** Everything has been sent. Says how it stands when it is proven, or after a while. */
  private async complete(s: Saved, sha1: string | null): Promise<UploadStatus> {
    if (s.source && s.phase === "open") throw fetching();
    if (s.phase === "open") {
      await this.quiet();
      const parts = await this.look(s);
      // Another call may have got further while this one asked.
      if (s.phase === "open") {
        if (s.offset < s.upload.sizeBytes) {
          throw new UploadError(409, "upload_incomplete", `The storage holds ${s.offset} of ${s.upload.sizeBytes} bytes`, { receivedBytes: s.offset + s.tail, parts });
        }
        s.claimed = sha1;
        s.phase = "checking";
        await this.save();
      }
    }
    if (s.phase === "checking") {
      // Should this call end before the check does, the alarm goes on with it.
      await this.ctx.storage.setAlarm(Date.now() + MINUTE);
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.check(s), new Promise((r) => (timer = setTimeout(r, PATIENCE_MS)))]);
      clearTimeout(timer);
    }
    return this.view(s, null);
  }

  /** One check at a time; whoever asks meanwhile waits for the same one. */
  private check(s: Saved): Promise<void> {
    return (this.running ??= this.prove(s).finally(() => (this.running = null)));
  }

  private async prove(s: Saved): Promise<void> {
    // Counted as it starts: a run that takes the object down with it is given up in the end.
    s.attempts++;
    if (s.attempts > ATTEMPTS) return this.giveUp(s, "storage_unavailable", "The file could not be checked");
    await this.save();
    try {
      if (!(await this.proven(s))) {
        await this.ctx.storage.setAlarm(Date.now());
        return;
      }
    } catch (err) {
      if (err instanceof UploadError) return this.giveUp(s, err.code, err.message);
      if (s.upload.exclusive && !s.stored && err instanceof AdapterError && err.code === "conflict") return this.giveUp(s, nameTaken().code, nameTaken().message);
      const lasting = err instanceof AdapterError && (err.code === "invalid" || err.code === "not_found");
      // The code only: what a provider answers can hold an address that takes bytes.
      await this.heard(err);
      console.warn(JSON.stringify({ level: "warn", msg: "storage.upload_check_failed", upload: this.ctx.id?.name ?? null, tenantId: s.who.tenantId, connectionId: s.who.connectionId, attempt: s.attempts, code: err instanceof AdapterError || err instanceof CustodyError ? err.code : err instanceof Error ? err.name : "unknown" }));
      if (lasting && s.attempts >= 3) return this.giveUp(s, "upload_lost", "The storage provider could not put the file together; start it again");
      if (s.attempts >= ATTEMPTS) return this.giveUp(s, "storage_unavailable", "The storage did not answer for too long");
      await this.save();
      await this.ctx.storage.setAlarm(Date.now() + Math.min(60 * MINUTE, 10_000 * 2 ** (s.attempts - 1)));
    }
  }

  /** Puts the file together and proves it. False when there is more to read in another run. */
  private async proven(s: Saved): Promise<boolean> {
    const { adapter, uploads } = await this.provider(s);
    const { sizeBytes } = s.upload;
    const kind = adapter.capabilities.checksumKind;
    const ours = s.hashes && s.offset === sizeBytes ? Hashing.from(kind, s.hashes).digests() : null;
    if (!s.stored) {
      if (s.upload.exclusive && !uploads.publishesWhole) {
        if (s.publishing) s.unsure = true;
        else if (await adapter.find(s.upload.key)) throw nameTaken();
        s.publishing = true;
        await this.save();
      }
      // Where the provider wants to be told, and checks it: what was announced will do.
      s.stored = await uploads.finish(s.upload, ours ?? (s.claimed ? { sha1: s.claimed, own: null } : undefined)).catch(async (err: unknown) => {
        // The name may be taken by this very file, put there by a call whose answer was lost.
        const there = s.unsure && err instanceof AdapterError && err.code === "conflict" ? await adapter.find(s.upload.key) : null;
        if (!there) throw err;
        // What it was sent in is of no more use, whosever file that is. An exclusive upload's cancel leaves the file.
        await uploads.cancel(s.upload).catch(() => undefined);
        return there;
      });
      await this.save();
    }
    const o = s.stored;
    if (s.unsure && o.sizeBytes !== sizeBytes) throw nameTaken();
    if (o.sizeBytes !== sizeBytes) throw new UploadError(422, "upload_damaged", `The storage kept ${o.sizeBytes} of ${sizeBytes} bytes`);

    let truth: { sha1: string; sha256: string | null };
    const says = ours && (o.verified || o.sha1 === ours.sha1 ? true : ours.own !== null ? provesContent(o, { providerHash: ours.own }) : null);
    if (says === false) throw s.unsure ? nameTaken() : new UploadError(422, "upload_damaged", "The storage holds other bytes than were sent");
    if (ours && says) truth = ours;
    else if (!ours && o.sha1) truth = { sha1: o.sha1.toLowerCase(), sha256: null };
    else {
      const read = await this.readBack(s, adapter);
      if (!read) return false;
      if (ours && read.sha256 !== ours.sha256) throw s.unsure ? nameTaken() : new UploadError(422, "upload_damaged", "The storage holds other bytes than were sent");
      truth = read;
    }
    if (s.claimed !== null && s.claimed !== truth.sha1) throw new UploadError(422, "checksum_mismatch", "The file that arrived is not the one that was announced");

    s.file = { path: o.path, providerChecksum: o.providerChecksum, checksumKind: o.checksumKind, sizeBytes, sha1: truth.sha1, sha256: truth.sha256 };
    s.phase = "stored";
    s.read = null;
    s.attempts = 0;
    s.expiresAt = Date.now() + UNCLAIMED_MS;
    await this.save();
    await this.ctx.storage.setAlarm(s.expiresAt);
    return true;
  }

  /** Reads the file from the provider, to its end or as far as one run goes. */
  private async readBack(s: Saved, adapter: StorageAdapter): Promise<{ sha1: string; sha256: string } | null> {
    const { sizeBytes } = s.upload;
    // One that has been cut off twice is read in steps, which can be kept.
    const whole = sizeBytes <= ONE_RUN && !s.read && s.attempts <= 2;
    const end = Date.now() + RUN_MS;
    const long = whole ? null : s.read ? Hashing.from("etag", s.read.hashes) : Hashing.start("etag");
    const [sha1, sha256] = [hasherFor("sha1"), hasherFor("sha256")];
    let at = whole ? 0 : (s.read?.at ?? 0);
    const until = whole ? sizeBytes : Math.min(sizeBytes, at + A_RUN);
    while (at < until && Date.now() < end) {
      const length = Math.min(READ_AT_ONCE, until - at);
      const res = await adapter.get(s.stored!.path, { range: { offset: at, length } });
      if (!res?.body) throw new UploadError(422, "upload_damaged", "The file is not there after the upload");
      let got = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        got += chunk.byteLength;
        if (long) long.update(chunk);
        else {
          sha1.update(chunk);
          sha256.update(chunk);
        }
      }
      if (got !== length) throw new AdapterError(adapter.provider, 502, `read ${got} of ${length} bytes`, { code: "unavailable" });
      at += got;
    }
    if (at < sizeBytes) {
      // The faster hash cannot be kept: a slow storage is read from the start, once.
      s.read = long ? { at, hashes: long.save() } : { at: 0, hashes: Hashing.start("etag").save() };
      s.attempts = 0;
      await this.save();
      return null;
    }
    return long ? long.digests() : { sha1: sha1.digest(), sha256: sha256.digest() };
  }

  /** Ends the upload and takes away what the provider holds of it. */
  private async giveUp(s: Saved, code: string, message: string): Promise<void> {
    const was = s.phase;
    if (was === "stored" && s.upload.exclusive && !s.unsure) s.remove = s.stored;
    s.phase = "failed";
    s.error = { code, message };
    if (was === "stored" && s.upload.exclusive && s.unsure) this.leave(s);
    s.hashes = null;
    await this.dropTail(s);
    s.attempts = 0;
    await this.save();
    await this.tidy(s);
  }

  /** A file stays under its name, and whoever asks is told. */
  private leave(s: Saved): void {
    s.left = true;
    if (s.error) s.error = { ...s.error, message: `${s.error.message}; ${LEFT_THERE}` };
  }

  /** The space is given back at once; the provider is asked until it has cleaned up. */
  private async tidy(s: Saved): Promise<void> {
    if (this.env.POOL_LEDGER && s.reservationId) await ledgerFor(this.env.POOL_LEDGER, s.who.tenantId, DEFAULT_POOL).call({ op: "release", reservationId: s.reservationId }).catch(() => undefined);
    s.reservationId = null;
    s.file = null;
    try {
      const { adapter, uploads } = await this.provider(s);
      await uploads.cancel(s.upload);
      if (s.remove) {
        const now = await adapter.head(s.remove.path);
        if (now && isOurs(now, s.remove)) await adapter.delete(s.remove.path);
        else if (now) this.leave(s);
        s.remove = null;
      }
      s.untidy = false;
    } catch (err) {
      // A connection that was removed keeps its files: they are its owner's.
      if (err instanceof CustodyError && err.code === "not_found") s.untidy = false;
      else s.attempts++;
    }
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + (s.untidy && s.attempts < ATTEMPTS ? Math.min(DAY, MINUTE * 4 ** s.attempts) : DAY));
  }

  /** Not wanted, whatever has become of it. A file that a photo names is left alone. */
  private async drop(s: Saved): Promise<void> {
    if (s.phase === "failed") return;
    await this.quiet();
    // A check that is running would go on with a file that is being taken away.
    this.halt = true;
    await this.running?.catch(() => undefined);
    this.halt = false;
    if ((s.phase as UploadPhase) === "failed") return;
    if (s.stored) {
      // Named by a photo, or by one that was deleted a moment ago and whose file has its days in the trash.
      const [index, at] = [indexScope(this.env, await this.context(s)), { connection_id: s.who.connectionId, path: s.stored.path }];
      for (const table of ["photos_replica", "photos_trash_file"] as const) if ((await index.count(table, at)) > 0) return this.letGo(s);
    }
    await this.giveUp(s, "upload_cancelled", "This upload was cancelled");
  }

  /**
   * Whose it was has ended (ended.ts): nothing of it is kept, whatever the
   * provider says. What it had begun there is called off. A file that is whole
   * goes only where the person asked for their files to go.
   */
  private async end(files: boolean): Promise<Response> {
    const s = await this.load();
    if (s) {
      await this.quiet();
      this.halt = true;
      await this.running?.catch(() => undefined);
      this.halt = false;
      if (files) await this.drop(s).catch(() => undefined);
      else if (s.phase === "open") await this.provider(s).then(({ uploads }) => uploads.cancel(s.upload)).catch(() => undefined);
    }
    this.memory = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return Response.json({ data: null });
  }

  async alarm(): Promise<void> {
    const s = await this.load();
    if (!s) return;
    if (s.phase === "checking") {
      await this.ctx.storage.setAlarm(Date.now() + RUN_OVER_MS);
      return this.check(s);
    }
    if (s.phase === "failed") {
      if (s.untidy && s.attempts < ATTEMPTS) return this.tidy(s);
      this.memory = null;
      return this.ctx.storage.deleteAll();
    }
    const { source } = s;
    if (Date.now() < s.expiresAt && source && s.phase === "open") {
      await this.ctx.storage.setAlarm(Date.now() + RUN_OVER_MS);
      return (this.running ??= this.pull(s, source).finally(() => (this.running = null)));
    }
    if (Date.now() < s.expiresAt) return this.ctx.storage.setAlarm(s.expiresAt);
    await this.quiet();
    if (s.phase === "stored") return this.drop(s);
    await this.running?.catch(() => undefined);
    await this.giveUp(s, "upload_expired", `An upload has ${UPLOAD_DAYS} days to finish`);
  }
}

/** `maxBytes`: the largest it takes, where that is known. */
const tooLarge = (maxBytes?: number): UploadError => new UploadError(409, "large_upload_unsupported", "This storage does not take a file this large", maxBytes ? { maxBytes } : {});
/** A server that takes less than its kind does says so only when it is asked. */
const largest = (err: unknown): never => {
  throw err instanceof AdapterError && err.status === 413 ? tooLarge() : err;
};
const nameTaken = (): UploadError => new UploadError(409, "name_taken", "Another file has that name there");
const fetching = (): UploadError => new UploadError(409, "upload_fetches_itself", "PixelRoll fetches this file by itself");
const notOpen = (s: Saved): UploadError =>
  s.phase === "failed" ? new UploadError(410, s.error?.code ?? "upload_failed", s.error?.message ?? "This upload has ended") : new UploadError(409, "upload_complete", "This upload has all its bytes");

/** An error as the API says it: ours in full, a provider's by its kind only, since its own words can hold an address. */
function said(err: unknown): { code: string; message: string; details?: Record<string, unknown> } {
  if (err instanceof UploadError) return { code: err.code, message: err.message, details: err.details };
  if (err instanceof CustodyError) return { code: err.code, message: err.message };
  if (err instanceof AdapterError) return { code: ({ auth: "connection_tripped", scope: "scope_insufficient", throttled: "provider_rate_limited", quota: "quota_exceeded" } as Partial<Record<AdapterError["code"], string>>)[err.code] ?? "upstream_error", message: "The storage provider did not take it" };
  return { code: "upstream_error", message: "The storage did not answer" };
}
