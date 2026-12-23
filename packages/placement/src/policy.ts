import type { CopyGroup, PlacementConnection, Spread, Strategy } from "./types.js";

// Policies (grand design §1.4): ordered rules, the first that matches a photo
// says where its copies go. The JSON is the same in the API and the console.
// A photo no rule matches, and a library without a policy, follow the
// connections' roles. No rule can ask for less than one whole copy, or its shards.

export const MATCH_KINDS = ["image", "video", "raw", "live", "thumbnail"] as const;
export const SPREADS: Spread[] = ["account", "provider", "location"];
export const MAX_RULES = 50;
export const MAX_COPIES = 10;

export interface RuleMatch {
  any?: true;
  kind?: (typeof MATCH_KINDS)[number];
  /** "image/jpeg", or "image/*". */
  mime?: string;
  size_gt?: number;
  size_lt?: number;
  /** Days since it was taken. */
  age_gt_days?: number;
  album?: string;
  owner?: string;
  favourite?: boolean;
}

export interface PolicyRule {
  match: RuleMatch;
  copies: { pool: string; count: number }[];
  spread?: Spread;
  /**
   * Object Lock: the copy in this pool is held by its provider for so many days
   * from when it was made there. `compliance` cannot be taken back by anybody.
   */
  lock?: LockRule;
  /**
   * Erasure coding: the photo as k+m shards, each on a connection of its own in
   * this pool; any k give it back. `copies` may then be empty, and the whole
   * copy it was uploaded as goes once all shards are there.
   */
  erasure?: ErasureRule;
}
export interface ErasureRule {
  pool: string;
  k: number;
  m: number;
}
export const MAX_SHARDS = 30;
export interface LockRule {
  pool: string;
  days: number;
  mode: "governance" | "compliance";
}
export const MAX_LOCK_DAYS = 3650;

export interface PolicyRules {
  rules: PolicyRule[];
}

export interface Pool {
  id: string;
  strategy: Strategy;
  members: string[];
}

/** What rules ask about a photo. */
export interface AssetFacts {
  kind: RuleMatch["kind"];
  mime: string;
  sizeBytes: number;
  takenAt: number;
  ownerId: string;
  favourite: boolean;
  albumIds: readonly string[];
}

export interface PolicyProblem {
  /** Where in the JSON, e.g. "rules[1].copies[0].pool". */
  at: string;
  problem: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const MIME_RE = /^[a-z]+\/(?:\*|[a-z0-9.+-]+)$/;
const ALBUM_RE = /^alb_[0-9A-HJKMNP-TV-Z]{26}$/;
const OWNER_RE = /^[a-z]{2,4}_[0-9A-Za-z_-]{1,64}$/;

const MATCHERS: Record<keyof RuleMatch, [(v: unknown) => boolean, string]> = {
  any: [(v) => v === true, "true"],
  kind: [(v) => MATCH_KINDS.includes(v as never), `one of ${MATCH_KINDS.join(", ")}`],
  mime: [(v) => typeof v === "string" && MIME_RE.test(v), 'a type such as "image/jpeg" or "image/*"'],
  size_gt: [(v) => whole(v, 0, Number.MAX_SAFE_INTEGER), "a number of bytes"],
  size_lt: [(v) => whole(v, 1, Number.MAX_SAFE_INTEGER), "a number of bytes above 0"],
  age_gt_days: [(v) => whole(v, 0, 36_500), "0 to 36,500 days"],
  album: [(v) => typeof v === "string" && ALBUM_RE.test(v), "an album id"],
  owner: [(v) => typeof v === "string" && OWNER_RE.test(v), "a person's id"],
  favourite: [(v) => typeof v === "boolean", "true or false"],
};
/** A thumbnail is made by PixelRoll: these are the photo's own and say nothing about it. */
const NOT_FOR_THUMBNAILS: (keyof RuleMatch)[] = ["mime", "size_gt", "size_lt"];

/** Reads rules as they came in, or says everything that is wrong with them. Pools that hold too few connections are for `warnings`. */
export function parsePolicy(input: unknown, pools: ReadonlyMap<string, Pool>): { policy: PolicyRules } | { problems: PolicyProblem[] } {
  const problems: PolicyProblem[] = [];
  const bad = (at: string, problem: string) => void problems.push({ at, problem });
  const rules = isObject(input) ? input.rules : undefined;
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > MAX_RULES) return { problems: [{ at: "rules", problem: `1 to ${MAX_RULES} rules` }] };
  if (isObject(input)) for (const k of Object.keys(input)) if (k !== "rules") bad(k, "not known");

  const out: PolicyRule[] = rules.map((r: unknown, i) => {
    const at = `rules[${i}]`;
    const rule: PolicyRule = { match: {}, copies: [] };
    if (!isObject(r)) return bad(at, "an object"), rule;
    for (const k of Object.keys(r)) if (!["match", "copies", "spread", "lock", "erasure", "encrypt"].includes(k)) bad(`${at}.${k}`, "not known");

    const match = isObject(r.match) ? r.match : {};
    if (Object.keys(match).length === 0) bad(`${at}.match`, 'at least one condition; {"any": true} matches everything');
    for (const [k, v] of Object.entries(match)) {
      const m = Object.hasOwn(MATCHERS, k) ? MATCHERS[k as keyof RuleMatch] : null;
      if (!m) bad(`${at}.match.${k}`, "not known");
      else if (!m[0](v)) bad(`${at}.match.${k}`, m[1]);
      else Object.assign(rule.match, { [k]: v });
    }
    if (rule.match.any && Object.keys(match).length > 1) bad(`${at}.match`, '"any" stands alone');
    if (rule.match.kind === "thumbnail") for (const k of NOT_FOR_THUMBNAILS) if (k in match) bad(`${at}.match.${k}`, "does not go with thumbnails");

    const copies = Array.isArray(r.copies) ? (r.copies as unknown[]) : [];
    const sharded = r.erasure !== undefined && r.erasure !== null;
    if (copies.length === 0 && !(sharded && Array.isArray(r.copies))) bad(`${at}.copies`, "at least one copy");
    copies.forEach((c, j) => {
      const here = `${at}.copies[${j}]`;
      if (!isObject(c)) return bad(here, "{pool, count}");
      for (const k of Object.keys(c)) if (k !== "pool" && k !== "count") bad(`${here}.${k}`, "not known");
      if (typeof c.pool !== "string" || !pools.has(c.pool)) bad(`${here}.pool`, "a pool of this workspace");
      if (!whole(c.count, 1, MAX_COPIES)) bad(`${here}.count`, `1 to ${MAX_COPIES}`);
      if (typeof c.pool === "string" && whole(c.count, 1, MAX_COPIES)) rule.copies.push({ pool: c.pool, count: c.count });
    });
    if (rule.copies.reduce((n, c) => n + c.count, 0) > MAX_COPIES) bad(`${at}.copies`, `at most ${MAX_COPIES} copies in all`);

    if (r.spread !== undefined) {
      if (SPREADS.includes(r.spread as Spread)) rule.spread = r.spread as Spread;
      else bad(`${at}.spread`, `one of ${SPREADS.join(", ")}`);
    }
    // Written out in the design's example as "off", so they are read as that.
    if (r.lock !== undefined && r.lock !== null) {
      const l = isObject(r.lock) ? r.lock : {};
      const known = ["pool", "days", "mode"];
      if (!isObject(r.lock)) bad(`${at}.lock`, "{pool, days, mode}");
      for (const k of Object.keys(l)) if (!known.includes(k)) bad(`${at}.lock.${k}`, "not known");
      if (!rule.copies.some((c) => c.pool === l.pool)) bad(`${at}.lock.pool`, "a pool this rule puts a copy in");
      if (!whole(l.days, 1, MAX_LOCK_DAYS)) bad(`${at}.lock.days`, `1 to ${MAX_LOCK_DAYS} days`);
      if (l.mode !== "governance" && l.mode !== "compliance") bad(`${at}.lock.mode`, '"governance" or "compliance"');
      if (rule.match.kind === "thumbnail") bad(`${at}.lock`, "does not go with thumbnails");
      rule.lock = { pool: l.pool as string, days: l.days as number, mode: l.mode as LockRule["mode"] };
    }
    if (sharded) {
      const e = isObject(r.erasure) ? r.erasure : {};
      if (!isObject(r.erasure)) bad(`${at}.erasure`, "{pool, k, m}");
      for (const k of Object.keys(e)) if (!["pool", "k", "m"].includes(k)) bad(`${at}.erasure.${k}`, "not known");
      if (typeof e.pool !== "string" || !pools.has(e.pool)) bad(`${at}.erasure.pool`, "a pool of this workspace");
      if (!whole(e.k, 2, MAX_SHARDS)) bad(`${at}.erasure.k`, "2 or more: how many shards give the photo back");
      if (!whole(e.m, 1, MAX_SHARDS)) bad(`${at}.erasure.m`, "1 or more: how many can be lost");
      if (whole(e.k, 2, MAX_SHARDS) && whole(e.m, 1, MAX_SHARDS) && e.k + e.m > MAX_SHARDS) bad(`${at}.erasure`, `at most ${MAX_SHARDS} shards in all`);
      if (rule.match.kind === "thumbnail") bad(`${at}.erasure`, "does not go with thumbnails");
      rule.erasure = { pool: e.pool as string, k: e.k as number, m: e.m as number };
    }
    if (r.encrypt !== undefined && r.encrypt !== false) bad(`${at}.encrypt`, "not available yet");
    return rule;
  });
  return problems.length ? { problems } : { policy: { rules: out } };
}

/** What is allowed but probably not meant. */
export function warnings(policy: PolicyRules, pools: ReadonlyMap<string, Pool>, conns: PlacementConnection[]): PolicyProblem[] {
  const out: PolicyProblem[] = [];
  const live = new Map(conns.filter((c) => c.state === "active" || c.state === "paused").map((c) => [c.id, c]));
  const open = policy.rules.findIndex((r) => r.match.any);
  policy.rules.forEach((r, i) => {
    if (open >= 0 && i > open) out.push({ at: `rules[${i}]`, problem: "never reached: a rule before it matches everything" });
    const members = [...new Set(r.copies.flatMap((c) => pools.get(c.pool)?.members ?? []))].filter((id) => live.has(id));
    for (const [j, c] of r.copies.entries()) {
      const n = (pools.get(c.pool)?.members ?? []).filter((id) => live.has(id)).length;
      if (n < c.count) out.push({ at: `rules[${i}].copies[${j}]`, problem: `the pool has ${n} usable ${n === 1 ? "connection" : "connections"} for ${c.count} ${c.count === 1 ? "copy" : "copies"}` });
    }
    const wanted = r.copies.reduce((n, c) => n + c.count, 0);
    if (r.erasure) {
      const at = `rules[${i}].erasure`;
      const total = r.erasure.k + r.erasure.m;
      const usable = (pools.get(r.erasure.pool)?.members ?? []).filter((id) => live.has(id)).map((id) => live.get(id)!);
      if (usable.length < total) out.push({ at, problem: `the pool has ${usable.length} usable ${usable.length === 1 ? "connection" : "connections"} for ${total} shards, so photos stay whole` });
      const share = new Map<string, number>();
      for (const c of usable) share.set(domainKey(c, r.spread ?? "provider"), (share.get(domainKey(c, r.spread ?? "provider")) ?? 0) + 1);
      // Spread as evenly as can be, how many are with the one that has most?
      let most = 0;
      for (let left = total, round = 1; left > 0 && round <= usable.length; round++) {
        const n = [...share.values()].filter((x) => x >= round).length;
        if (n > 0) most = round;
        left -= n;
      }
      if (usable.length >= total && most > r.erasure.m) out.push({ at, problem: `${most} shards would be with one ${r.spread ?? "provider"}, and only ${r.erasure.m} may be lost` });
    }
    if (r.match.kind !== "thumbnail" && wanted === 1 && !r.erasure) out.push({ at: `rules[${i}].copies`, problem: "one copy is not a backup" });
    const domains = new Set(members.map((id) => domainKey(live.get(id)!, r.spread ?? "provider")));
    if (wanted > 1 && domains.size === 1 && members.length > 1) out.push({ at: `rules[${i}]`, problem: `every copy would be with one ${r.spread ?? "provider"}` });
  });
  return out;
}

function matches(m: RuleMatch, a: AssetFacts, now: number): boolean {
  if (m.any) return a.kind !== "thumbnail";
  if (m.kind !== undefined ? m.kind !== a.kind : a.kind === "thumbnail") return false;
  if (m.mime !== undefined && !(m.mime.endsWith("/*") ? a.mime.startsWith(m.mime.slice(0, -1)) : a.mime === m.mime)) return false;
  if (m.size_gt !== undefined && a.sizeBytes <= m.size_gt) return false;
  if (m.size_lt !== undefined && a.sizeBytes >= m.size_lt) return false;
  if (m.age_gt_days !== undefined && now - a.takenAt <= m.age_gt_days * 86_400_000) return false;
  if (m.album !== undefined && !a.albumIds.includes(m.album)) return false;
  if (m.owner !== undefined && m.owner !== a.ownerId) return false;
  return m.favourite === undefined || m.favourite === a.favourite;
}

/** The first rule for a photo. Thumbnails are only for rules that name them: "any" means any photo. */
export function ruleFor(policy: PolicyRules | null, facts: AssetFacts, now: number): { rule: PolicyRule; index: number } | null {
  const index = policy?.rules.findIndex((r) => matches(r.match, facts, now)) ?? -1;
  return index < 0 ? null : { rule: policy!.rules[index]!, index };
}

/** What a policy's rules look at that can change after an upload. */
export function watches(policy: PolicyRules): { albums: boolean; favourite: boolean; age: boolean } {
  const some = (k: keyof RuleMatch) => policy.rules.some((r) => r.match[k] !== undefined);
  return { albums: some("album"), favourite: some("favourite"), age: some("age_gt_days") };
}

/** The role-based default rule (design §1.4): primaries, then each backup. */
export function roleGroups(conns: PlacementConnection[]): CopyGroup[] {
  // One being drained is on its way out: no photo is owed a copy there.
  const live = conns.filter((c) => c.state !== "removed" && c.state !== "draining");
  const primaries = live.filter((c) => c.role === "primary").map((c) => c.id);
  const backups = live.filter((c) => c.role === "backup").map((c) => c.id);
  const groups: CopyGroup[] = [];
  if (primaries.length) groups.push({ from: primaries, count: 1 });
  if (backups.length) groups.push({ from: backups, count: backups.length });
  return groups;
}

/** Of a photo that is to be kept as shards alone, and cannot be yet, or ever. */
export const WHOLE_COPIES = 2;
/** Cutting a file into shards reads all of it, a few times, in one go. A larger one is kept whole: twice, where its rule asks for shards alone. */
export const MAX_ERASURE_BYTES = 2 * 1024 ** 3;

/** Where a photo's copies belong: by its rule, or by role. */
export function groupsFor(policy: PolicyRules | null, facts: AssetFacts, pools: ReadonlyMap<string, Pool>, conns: PlacementConnection[], now: number): { groups: CopyGroup[]; spread: Spread; rule: number | null; lock?: LockRule; erasure?: ErasureRule } {
  const found = ruleFor(policy, facts, now);
  if (!found) return { groups: roleGroups(conns), spread: "provider", rule: null };
  const { rule, index } = found;
  const erasure = facts.sizeBytes > MAX_ERASURE_BYTES ? undefined : rule.erasure;
  const groups: CopyGroup[] = rule.copies.map((c) => ({ from: pools.get(c.pool)?.members ?? [], count: c.count, pool: c.pool, strategy: pools.get(c.pool)?.strategy ?? "rendezvous" }));
  if (rule.erasure && !erasure && groups.length === 0) groups.push({ from: pools.get(rule.erasure.pool)?.members ?? [], count: WHOLE_COPIES, pool: rule.erasure.pool });
  return {
    groups,
    spread: rule.spread ?? "provider",
    rule: index,
    ...(rule.lock ? { lock: rule.lock } : {}),
    ...(erasure ? { erasure } : {}),
  };
}

/** What would be lost together with a connection. */
export function domainKey(c: PlacementConnection, spread: Spread): string {
  const d = c.failureDomain;
  if (spread === "provider") return d.provider ?? `conn:${c.id}`;
  if (spread === "account") return `${d.provider ?? ""}/${d.account ?? c.id}`;
  return d.location ?? `conn:${c.id}`;
}

/** The very place its files are in. Two connections to one folder hold one copy between them, not two. */
export function placeKey(c: PlacementConnection): string {
  const { provider, account } = c.failureDomain;
  return provider && account && c.rootPath !== undefined ? `${provider}|${account}|${c.rootPath}` : `conn:${c.id}`;
}
