// The ConnectionGovernor (storage-hub design, risk PXH-C): one per connection,
// between PixelRoll and a provider. It paces requests, learns the rate the
// provider will bear, keeps room for what a person is waiting for, and stops
// calling a connection that is down or has lost its access.
//
// - Token bucket: `rate` requests a second, with a second's worth saved up.
// - AIMD: a 429 halves the rate; successes raise it a little each second. The
//   manifest's hint is only where it starts.
// - Breaker: closed, or open after an auth failure or several outages in a row,
//   or half open, when one trial request decides.
//
// This is the logic alone, over a clock and plain state, so it runs the same in
// the Durable Object and in tests.

export type Breaker = "closed" | "open" | "half_open";
export type TripReason = "auth" | "unavailable";
/** throttled: the provider said slow down. error: an answer that says nothing about its health. */
export type Outcome = "ok" | "error" | "throttled" | "unavailable" | "auth";

/** Most urgent first. A person waits for the first; the last can always wait. */
export const PRIORITY = { interactive: 1, repair: 5, background: 9 } as const;

export interface Hint {
  requestsPerSecond: number;
  concurrency: number;
}

export interface GovernorState {
  hint: Hint;
  rate: number;
  tokens: number;
  at: number;
  /** The provider asked for silence until then. */
  pausedUntil: number;
  cutAt: number;
  raisedAt: number;
  breaker: Breaker;
  reason: TripReason | null;
  failures: number;
  /** When an open breaker allows a trial. */
  openUntil: number;
  /** How often in a row it has opened; the wait doubles with each. */
  trips: number;
  latencyMs: number | null;
}

export type Acquired =
  | { ok: true; lease: string; waitMs: number }
  | { ok: false; code: "connection_tripped" | "provider_rate_limited"; reason: TripReason | null; retryAfterMs: number };

export interface Reported {
  breaker: Breaker;
  /** Set when this report changed the breaker. */
  transition: { from: Breaker; to: Breaker; reason: TripReason | null } | null;
  rate: number;
}

const MIN_RATE = 0.2;
/** How far above the hint a rate may grow. */
const HEADROOM = 4;
/** 429s that arrive together are one signal, not many. */
const CUT_COOLDOWN_MS = 1000;
const RAISE_EVERY_MS = 1000;
const FAILURES_TO_OPEN = 5;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 60 * 60 * 1000;
/** A caller that vanished gives its place back after this. */
const LEASE_MS = 5 * 60 * 1000;

/** The longest a request may be asked to wait for its turn. */
function patience(priority: number): number {
  return priority <= PRIORITY.interactive ? 10_000 : 30_000;
}

export function initialState(hint: Hint, now: number): GovernorState {
  return {
    hint,
    rate: hint.requestsPerSecond,
    tokens: hint.requestsPerSecond,
    at: now,
    pausedUntil: 0,
    cutAt: 0,
    raisedAt: now,
    breaker: "closed",
    reason: null,
    failures: 0,
    openUntil: 0,
    trips: 0,
    latencyMs: null,
  };
}

export class Governor {
  private readonly leases = new Map<string, { until: number; trial: boolean }>();

  constructor(
    public state: GovernorState,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get inFlight(): number {
    const now = this.now();
    for (const [id, l] of this.leases) if (l.until <= now) this.leases.delete(id);
    return this.leases.size;
  }

  private burst(): number {
    return Math.max(1, this.state.rate);
  }

  private refill(now: number): void {
    const s = this.state;
    s.tokens = Math.min(this.burst(), s.tokens + ((now - s.at) / 1000) * s.rate);
    s.at = now;
  }

  acquire(priority: number): Acquired {
    const s = this.state;
    const now = this.now();
    const inFlight = this.inFlight;
    let trial = false;
    if (s.breaker !== "closed") {
      const trying = [...this.leases.values()].some((l) => l.trial);
      if (now < s.openUntil || trying) return { ok: false, code: "connection_tripped", reason: s.reason, retryAfterMs: Math.max(1000, s.openUntil - now) };
      s.breaker = "half_open";
      trial = true;
    }
    this.refill(now);
    const urgent = priority <= PRIORITY.interactive;
    // Background work leaves a third of the places and of the saved-up tokens
    // for someone who is waiting; with one place, it is shared.
    const places = urgent ? s.hint.concurrency : Math.max(1, Math.floor((s.hint.concurrency * 2) / 3));
    if (inFlight >= places) return { ok: false, code: "provider_rate_limited", reason: null, retryAfterMs: Math.min(1000, Math.ceil(1000 / s.rate)) };
    const keep = urgent ? 0 : this.burst() / 3;
    const forToken = Math.max(0, Math.ceil(((1 + keep - s.tokens) / s.rate) * 1000));
    const waitMs = Math.max(forToken, s.pausedUntil - now, 0);
    if (waitMs > patience(priority)) return { ok: false, code: "provider_rate_limited", reason: null, retryAfterMs: waitMs };
    // The token is taken now, so the next caller queues behind this one.
    s.tokens -= 1;
    const lease = crypto.randomUUID();
    this.leases.set(lease, { until: now + waitMs + LEASE_MS, trial });
    return { ok: true, lease, waitMs };
  }

  /** What came of a request. `lease` is null when it failed before it was sent (a refused credential). */
  report(lease: string | null, outcome: Outcome, detail: { latencyMs?: number; retryAfterMs?: number | null } = {}): Reported {
    const s = this.state;
    const now = this.now();
    const from = s.breaker;
    const trial = lease !== null && (this.leases.get(lease)?.trial ?? false);
    if (lease !== null) this.leases.delete(lease);
    this.refill(now);

    if (outcome === "ok" && detail.latencyMs !== undefined) s.latencyMs = s.latencyMs === null ? detail.latencyMs : s.latencyMs * 0.8 + detail.latencyMs * 0.2;

    switch (outcome) {
      case "ok":
      case "error":
        // Any real answer shows the provider is there.
        s.failures = 0;
        if (from !== "closed" && trial) this.close();
        if (outcome === "ok" && now - s.raisedAt >= RAISE_EVERY_MS && now >= s.pausedUntil) {
          s.rate = Math.min(s.hint.requestsPerSecond * HEADROOM, s.rate + s.hint.requestsPerSecond / 20);
          s.raisedAt = now;
        }
        break;
      case "throttled":
        // It answered, so it is there; the trial is over.
        s.failures = 0;
        if (from !== "closed" && trial) this.close();
        if (now - s.cutAt >= CUT_COOLDOWN_MS) {
          s.rate = Math.max(MIN_RATE, s.rate / 2);
          s.tokens = Math.min(s.tokens, 0);
          s.cutAt = now;
          s.raisedAt = now;
        }
        if (detail.retryAfterMs) s.pausedUntil = Math.max(s.pausedUntil, now + Math.min(detail.retryAfterMs, LONGEST_WAIT_MS));
        break;
      case "auth":
        this.open("auth", now);
        break;
      case "unavailable":
        s.failures++;
        // Requests already on their way when it opened do not open it again.
        if (trial || (from === "closed" && s.failures >= FAILURES_TO_OPEN)) this.open("unavailable", now);
        break;
    }
    return { breaker: s.breaker, transition: s.breaker === from ? null : { from, to: s.breaker, reason: s.reason }, rate: s.rate };
  }

  private open(reason: TripReason, now: number): void {
    const s = this.state;
    if (s.breaker === "open" && now < s.openUntil) return;
    s.trips++;
    s.breaker = "open";
    s.reason = reason;
    s.openUntil = now + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (s.trips - 1));
  }

  private close(): void {
    Object.assign(this.state, { breaker: "closed", reason: null, failures: 0, openUntil: 0, trips: 0 } satisfies Partial<GovernorState>);
  }

  /** A person fixed it (reconnected, or a check passed): start afresh, at the rate already learned. */
  reset(): Reported {
    const from = this.state.breaker;
    this.close();
    this.state.pausedUntil = 0;
    return { breaker: "closed", transition: from === "closed" ? null : { from, to: "closed", reason: null }, rate: this.state.rate };
  }
}
