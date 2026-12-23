// The PoolLedger (design §1.3, §1.5): one Durable Object per tenant pool. It
// is the single writer for capacity, so two uploads can never both reserve
// the last free bytes of a connection. Reservations expire (an upload that
// dies releases its bytes); commit turns a reservation into used bytes.
//
// `Ledger` is the logic over a small key-value storage interface, so it runs
// the same in the Durable Object and in tests.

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
}

export interface ConnectionUsage {
  connectionId: string;
  capBytes: number | null;
  usedBytes: number;
  reservedBytes: number;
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

  /** Cap and used bytes come from the connection row and its quota reading. */
  async setConnection(connectionId: string, capBytes: number | null, usedBytes: number): Promise<void> {
    if (!Number.isFinite(usedBytes) || usedBytes < 0) throw new LedgerError("invalid", "usedBytes must be >= 0");
    await this.storage.put(`con:${connectionId}`, { capBytes, usedBytes });
  }

  async usage(connectionId: string): Promise<ConnectionUsage> {
    const c = (await this.storage.get<{ capBytes: number | null; usedBytes: number }>(`con:${connectionId}`)) ?? { capBytes: null, usedBytes: 0 };
    const reservedBytes = (await this.reservations()).filter((r) => r.connectionId === connectionId).reduce((n, r) => n + r.bytes, 0);
    return { connectionId, capBytes: c.capBytes, usedBytes: c.usedBytes, reservedBytes };
  }

  /** Every connection that has a limit, bytes or a reservation. */
  async all(): Promise<ConnectionUsage[]> {
    const [cons, live] = await Promise.all([this.storage.list<{ capBytes: number | null; usedBytes: number }>({ prefix: "con:" }), this.reservations()]);
    const ids = new Set([...[...cons.keys()].map((k) => k.slice(4)), ...live.map((r) => r.connectionId)]);
    return [...ids].map((connectionId) => {
      const c = cons.get(`con:${connectionId}`);
      return { connectionId, capBytes: c?.capBytes ?? null, usedBytes: c?.usedBytes ?? 0, reservedBytes: live.filter((r) => r.connectionId === connectionId).reduce((n, r) => n + r.bytes, 0) };
    });
  }

  async reserve(connectionId: string, bytes: number, ttlMs = DEFAULT_TTL_MS): Promise<Reservation> {
    if (!Number.isInteger(bytes) || bytes <= 0) throw new LedgerError("invalid", "bytes must be a positive integer");
    const u = await this.usage(connectionId);
    if (u.capBytes !== null && u.usedBytes + u.reservedBytes + bytes > u.capBytes) {
      throw new LedgerError("quota_exceeded", `connection ${connectionId} has ${u.capBytes - u.usedBytes - u.reservedBytes} bytes free`);
    }
    const r: Reservation = { id: `rsv_${crypto.randomUUID().replace(/-/g, "")}`, connectionId, bytes, expiresAt: this.now() + ttlMs };
    await this.storage.put(`rsv:${r.id}`, r);
    return r;
  }

  /** The upload landed: its bytes move from reserved to used. */
  async commit(reservationId: string, actualBytes?: number): Promise<ConnectionUsage> {
    if (!RSV_RE.test(reservationId)) throw new LedgerError("invalid", "bad reservation id");
    const r = await this.storage.get<Reservation>(`rsv:${reservationId}`);
    if (!r || r.expiresAt <= this.now()) throw new LedgerError("not_found", "reservation expired or unknown");
    await this.storage.delete(`rsv:${reservationId}`);
    const c = (await this.storage.get<{ capBytes: number | null; usedBytes: number }>(`con:${r.connectionId}`)) ?? { capBytes: null, usedBytes: 0 };
    await this.storage.put(`con:${r.connectionId}`, { ...c, usedBytes: c.usedBytes + (actualBytes ?? r.bytes) });
    return this.usage(r.connectionId);
  }

  async release(reservationId: string): Promise<boolean> {
    if (!RSV_RE.test(reservationId)) return false;
    return this.storage.delete(`rsv:${reservationId}`);
  }

  /** Bytes freed on a connection (a copy deleted or drained). */
  async free(connectionId: string, bytes: number): Promise<ConnectionUsage> {
    const c = (await this.storage.get<{ capBytes: number | null; usedBytes: number }>(`con:${connectionId}`)) ?? { capBytes: null, usedBytes: 0 };
    await this.storage.put(`con:${connectionId}`, { ...c, usedBytes: Math.max(0, c.usedBytes - bytes) });
    return this.usage(connectionId);
  }
}
