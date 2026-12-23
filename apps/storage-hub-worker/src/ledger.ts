import { HIGH_WATER } from "@saas/placement";

// The PoolLedger (design §1.3, §1.5; PXP-4): one Durable Object per tenant. It
// is the single writer for capacity, so two uploads can never both reserve
// the last free bytes of a connection. Reservations expire (an upload that
// dies releases its bytes); commit turns a reservation into used bytes.
//
// Two limits hold at once. The owner's own (`capBytes`) is on what PixelRoll
// keeps there, thumbnails included, which this ledger knows exactly. The
// provider's (`quota`) is on everything in the account, and its reading is
// hours old: what was written since is added to it, and what was deleted since
// is not taken off, because providers can take days to notice (PXP-A).
//
// `Ledger` is the logic over a small key-value storage interface, so it runs
// the same in the Durable Object and in tests. Calls must not overlap: the
// Durable Object takes them one at a time.

export interface LedgerStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(opts: { prefix: string }): Promise<Map<string, T>>;
}

export interface Reservation {
  id: string;
  connectionId: string;
  bytes: number;
  expiresAt: number;
  /** When it was made. */
  at?: number;
}

interface Entry {
  capBytes: number | null;
  usedBytes: number;
  /** Of those, files a person copied here, which no photo's row counts. */
  otherBytes?: number;
  /** The provider's last reading. */
  quota?: { used: number; total: number };
  /** Bytes written in each hour, for the hours a reading may not have in it yet. */
  fresh?: Record<string, number>;
  /** The provider said it is full, whatever the reading: believed until then, or until a new reading. */
  fullUntil?: number;
  /** Above the high-water mark, and said so. */
  high?: boolean;
  /** Counts and times changes, so that a recount can tell it was overtaken. */
  changes?: number;
  changedAt?: number;
  /** When a file last landed on it. */
  wroteAt?: number;
}

export interface ConnectionUsage {
  connectionId: string;
  capBytes: number | null;
  usedBytes: number;
  reservedBytes: number;
  /** What the account holds as far as we know: the reading, and what was written since. Null where the provider does not say. */
  quotaUsed: number | null;
  quotaTotal: number | null;
  /** The provider refused a file for want of space, and nothing has changed since. */
  full: boolean;
  /** It has just gone over the high-water mark: said once, until it is well below it again. */
  crossed?: true;
  changes: number;
  wroteAt: number | null;
}

export class LedgerError extends Error {
  constructor(
    readonly code: "quota_exceeded" | "not_found" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

const RSV_RE = /^rsv_[0-9a-f]{32}$/;
const DEFAULT_TTL_MS = 30 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** Below this it may cross the high-water mark again; a file or two coming and going says nothing new. */
const HIGH_AGAIN = 0.85;
/** A recount is of rows; an upload's row is written a moment after its bytes are counted here. */
const QUIET_MS = 2 * 60 * 1000;

export class Ledger {
  constructor(
    private readonly storage: LedgerStorage,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private async reservations(): Promise<Reservation[]> {
    const all = await this.storage.list<Reservation>({ prefix: "rsv:" });
    const live: Reservation[] = [];
    for (const [key, r] of all) {
      if (r.expiresAt <= this.now()) await this.storage.delete(key);
      else live.push(r);
    }
    return live;
  }

  private async entry(connectionId: string): Promise<Entry> {
    return (await this.storage.get<Entry>(`con:${connectionId}`)) ?? { capBytes: null, usedBytes: 0 };
  }

  private describe(connectionId: string, e: Entry, live: Reservation[]): ConnectionUsage {
    const fresh = Object.values(e.fresh ?? {}).reduce((n, b) => n + b, 0);
    return {
      connectionId,
      capBytes: e.capBytes,
      usedBytes: e.usedBytes,
      reservedBytes: live.filter((r) => r.connectionId === connectionId).reduce((n, r) => n + r.bytes, 0),
      quotaUsed: e.quota ? e.quota.used + fresh : null,
      quotaTotal: e.quota?.total ?? null,
      full: (e.fullUntil ?? 0) > this.now(),
      changes: e.changes ?? 0,
      wroteAt: e.wroteAt ?? null,
    };
  }

  /** Writes an entry down, and says whether that took it over the high-water mark. */
  private async save(connectionId: string, e: Entry): Promise<ConnectionUsage> {
    const u = this.describe(connectionId, e, await this.reservations());
    const fill = Math.max(u.capBytes ? u.usedBytes / u.capBytes : 0, u.quotaTotal ? u.quotaUsed! / u.quotaTotal : 0);
    const crossed = fill >= HIGH_WATER && !e.high;
    const high = fill >= HIGH_WATER || (e.high === true && fill >= HIGH_AGAIN);
    await this.storage.put(`con:${connectionId}`, { ...e, high });
    return crossed ? { ...u, crossed: true } : u;
  }

  private wrote(e: Entry, bytes: number, other: boolean): Entry {
    const hour = String(Math.floor(this.now() / HOUR));
    // Without a reading there is nothing to add to.
    const fresh = e.quota ? { ...e.fresh, [hour]: (e.fresh?.[hour] ?? 0) + bytes } : e.fresh;
    return { ...e, usedBytes: e.usedBytes + bytes, ...(other ? { otherBytes: (e.otherBytes ?? 0) + bytes } : {}), ...(fresh ? { fresh } : {}), changes: (e.changes ?? 0) + 1, changedAt: this.now(), wroteAt: this.now() };
  }

  /** The owner's limit; and what is used, where that is known better than here. */
  async setConnection(connectionId: string, capBytes: number | null, usedBytes?: number): Promise<ConnectionUsage> {
    if (usedBytes !== undefined && !(Number.isFinite(usedBytes) && usedBytes >= 0)) throw new LedgerError("invalid", "usedBytes must be >= 0");
    return this.save(connectionId, { ...(await this.entry(connectionId)), capBytes, ...(usedBytes === undefined ? {} : { usedBytes }) });
  }

  /**
   * What the provider says is used and there in all. Its figure can miss what
   * was written in the last hour, so that much is counted on top of it: better
   * a little less room than there is than a file it refuses.
   */
  async setQuota(connectionId: string, used: number, total: number | null): Promise<ConnectionUsage> {
    if (!(used >= 0) || !(total === null || total >= 0)) throw new LedgerError("invalid", "quota must be >= 0");
    const e = await this.entry(connectionId);
    const fresh = e.fresh ?? {};
    delete e.quota;
    delete e.fresh;
    delete e.fullUntil;
    if (total === null) return this.save(connectionId, e);
    const hour = Math.floor(this.now() / HOUR);
    return this.save(connectionId, { ...e, quota: { used, total }, fresh: Object.fromEntries(Object.entries(fresh).filter(([h]) => Number(h) >= hour - 1)) });
  }

  /** The provider refused a file: it is full, whatever its last reading said. */
  async setFull(connectionId: string): Promise<ConnectionUsage> {
    return this.save(connectionId, { ...(await this.entry(connectionId)), fullUntil: this.now() + HOUR });
  }

  async usage(connectionId: string): Promise<ConnectionUsage> {
    return this.describe(connectionId, await this.entry(connectionId), await this.reservations());
  }

  /** Every connection that has a limit, bytes or a reservation. */
  async all(): Promise<ConnectionUsage[]> {
    const [cons, live] = [await this.storage.list<Entry>({ prefix: "con:" }), await this.reservations()];
    const ids = new Set([...[...cons.keys()].map((k) => k.slice(4)), ...live.map((r) => r.connectionId)]);
    return [...ids].map((id) => this.describe(id, cons.get(`con:${id}`) ?? { capBytes: null, usedBytes: 0 }, live));
  }

  async reserve(connectionId: string, bytes: number, ttlMs = DEFAULT_TTL_MS): Promise<Reservation> {
    if (!Number.isInteger(bytes) || bytes <= 0) throw new LedgerError("invalid", "bytes must be a positive integer");
    const u = await this.usage(connectionId);
    if (u.full) throw new LedgerError("quota_exceeded", `connection ${connectionId} is full, its provider says`);
    if (u.capBytes !== null && u.usedBytes + u.reservedBytes + bytes > u.capBytes) {
      throw new LedgerError("quota_exceeded", `connection ${connectionId} has ${Math.max(0, u.capBytes - u.usedBytes - u.reservedBytes)} bytes left of its limit`);
    }
    if (u.quotaTotal !== null && u.quotaUsed! + u.reservedBytes + bytes > u.quotaTotal) {
      throw new LedgerError("quota_exceeded", `connection ${connectionId} has ${Math.max(0, u.quotaTotal - u.quotaUsed! - u.reservedBytes)} bytes left at its provider`);
    }
    const r: Reservation = { id: `rsv_${crypto.randomUUID().replace(/-/g, "")}`, connectionId, bytes, expiresAt: this.now() + ttlMs, at: this.now() };
    await this.storage.put(`rsv:${r.id}`, r);
    return r;
  }

  /**
   * The upload landed: its bytes move from reserved to used. With `late`, the
   * connection to count them on when the reservation ran out meanwhile: the file
   * is there whether or not it still had a place. `other`: it is not a photo's copy.
   */
  async commit(reservationId: string, actualBytes?: number, late?: string, other = false): Promise<ConnectionUsage> {
    if (!RSV_RE.test(reservationId)) throw new LedgerError("invalid", "bad reservation id");
    const r = await this.storage.get<Reservation>(`rsv:${reservationId}`);
    if (!r || r.expiresAt <= this.now()) {
      if (late === undefined || actualBytes === undefined) throw new LedgerError("not_found", "reservation expired or unknown");
      return this.save(late, this.wrote(await this.entry(late), actualBytes, other));
    }
    await this.storage.delete(`rsv:${reservationId}`);
    return this.save(r.connectionId, this.wrote(await this.entry(r.connectionId), actualBytes ?? r.bytes, other));
  }

  async release(reservationId: string): Promise<boolean> {
    if (!RSV_RE.test(reservationId)) return false;
    return this.storage.delete(`rsv:${reservationId}`);
  }

  /** Bytes freed on a connection (a copy deleted or drained). The provider's reading stands until the next one. */
  async free(connectionId: string, bytes: number): Promise<ConnectionUsage> {
    const e = await this.entry(connectionId);
    return this.save(connectionId, { ...e, usedBytes: Math.max(0, e.usedBytes - bytes), changes: (e.changes ?? 0) + 1, changedAt: this.now() });
  }

  /**
   * What the photos' rows say is used, to put right what lost calls left behind. Only
   * when nothing changed since `changes` was read and nothing is on its way:
   * otherwise the count is older than the ledger. A large upload can be on its way
   * for days, and is waited for only at first: at worst its photo's row is seen
   * before its bytes are counted here, and they count twice until the next recount.
   * Returns whether it was taken.
   */
  async recount(connectionId: string, usedBytes: number, changes: number): Promise<boolean> {
    const e = await this.entry(connectionId);
    const busy = (e.changes ?? 0) !== changes || (e.changedAt ?? 0) > this.now() - QUIET_MS || (await this.reservations()).some((r) => r.connectionId === connectionId && (r.at ?? 0) > this.now() - HOUR);
    if (busy || !Number.isFinite(usedBytes) || usedBytes < 0) return false;
    const all = usedBytes + (e.otherBytes ?? 0);
    if (all !== e.usedBytes) await this.save(connectionId, { ...e, usedBytes: all });
    return true;
  }
}
