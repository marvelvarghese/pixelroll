// Pacing for one AI connection (ai-integrations design §4, PXI-3): the monthly
// call cap, and the same breaker idea as storage's ConnectionGovernor. It is
// simpler than that one because a tenant's calls all come from one place, its
// AiRunner, so there is no bucket to share: the runner's own limit paces them.
// Plain state over a clock, so it runs the same in the Durable Object and tests.

export type TripReason = "auth" | "unavailable" | "throttled";
/** answered: any real answer, good or bad. */
export type CallOutcome = "answered" | "auth" | "unavailable" | "throttled";

export interface GovernorState {
  /** YYYY-MM, UTC, that `calls` counts. */
  month: string;
  calls: number;
  pausedUntil: number;
  reason: TripReason | null;
  /** In a row. */
  failures: number;
  /** Pauses in a row; each is twice as long as the one before. */
  trips: number;
}

export type Admitted = { ok: true } | { ok: false; until: number; why: TripReason | "cap" };

const FAILURES_TO_PAUSE = 3;
const FIRST_PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 60 * 60 * 1000;

export const monthOf = (now: number): string => new Date(now).toISOString().slice(0, 7);
function nextMonth(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export function newGovernor(now: number): GovernorState {
  return { month: monthOf(now), calls: 0, pausedUntil: 0, reason: null, failures: 0, trips: 0 };
}

/** Until when no call may go out; 0 when one may. Counts nothing. */
export function restsUntil(s: GovernorState, cap: number | null, now: number): number {
  if (cap !== null && (s.month === monthOf(now) ? s.calls : 0) >= cap) return nextMonth(now);
  return s.pausedUntil > now ? s.pausedUntil : 0;
}

/** May one call go out now? If so it is counted here, before it is sent, so a cap is never passed. */
export function admit(s: GovernorState, cap: number | null, now: number, forced = false): Admitted {
  if (s.month !== monthOf(now)) {
    s.month = monthOf(now);
    s.calls = 0;
  }
  if (cap !== null && s.calls >= cap) return { ok: false, until: nextMonth(now), why: "cap" };
  if (!forced && s.pausedUntil > now) return { ok: false, until: s.pausedUntil, why: s.reason ?? "unavailable" };
  s.calls++;
  return { ok: true };
}

export function report(s: GovernorState, outcome: CallOutcome, now: number, retryAfterMs: number | null = null): void {
  if (outcome === "answered") {
    Object.assign(s, { pausedUntil: 0, reason: null, failures: 0, trips: 0 });
    return;
  }
  // Calls already on their way when it paused do not pause it again.
  if (s.pausedUntil > now) return;
  s.failures++;
  if (outcome === "unavailable" && s.trips === 0 && s.failures < FAILURES_TO_PAUSE) return;
  s.trips++;
  s.reason = outcome;
  const wait = outcome === "auth" ? LONGEST_PAUSE_MS : (retryAfterMs ?? FIRST_PAUSE_MS * 2 ** (s.trips - 1));
  s.pausedUntil = now + Math.min(Math.max(wait, 1000), LONGEST_PAUSE_MS);
}

/** Someone checked it and it works. */
export function clearPause(s: GovernorState): void {
  Object.assign(s, { pausedUntil: 0, reason: null, failures: 0, trips: 0 });
}
