// A lock that nobody can take off (`compliance`; placement design §4; PXP-11) is
// agreed to by whoever brings more photos under it: by a policy, by a pool, or by
// a library's owner. This says what is being agreed to, and whether it was.

/** A policy with such a lock, as it is told to whoever is asked. */
export interface CompliancePolicy {
  id: string;
  name: string;
  version: number;
  /** For how many days it locks: the most of its rules. */
  days: number;
}

/** For how many days a policy's rules lock so that nobody can take it off, in this pool or in any; null: they do not. */
export function complianceDays(rulesJson: string, poolId?: string): number | null {
  const { rules } = JSON.parse(rulesJson) as { rules: { lock?: { pool: string; days: number; mode: string } | null }[] };
  const days = rules.flatMap((r) => (r.lock?.mode === "compliance" && (poolId === undefined || r.lock.pool === poolId) ? [r.lock.days] : []));
  return days.length ? Math.max(...days) : null;
}

/**
 * Whether the person said yes to these policies. `ask`: they did not. `changed`:
 * they did to something else: a policy was changed while they read about it, or
 * another one has taken its place. That is only known when the policies they saw
 * come with the yes (`acceptedPolicies`).
 */
export function agreed(body: Record<string, unknown>, policies: CompliancePolicy[]): "yes" | "ask" | "changed" {
  if (policies.length === 0) return "yes";
  if (body.acceptCompliance !== true) return "ask";
  if (body.acceptedPolicies === undefined) return "yes";
  const seen = Array.isArray(body.acceptedPolicies) ? (body.acceptedPolicies as ({ id?: unknown; version?: unknown } | null)[]) : [];
  return policies.every((p) => seen.some((s) => s?.id === p.id && s.version === p.version)) ? "yes" : "changed";
}
