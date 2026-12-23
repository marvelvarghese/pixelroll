// The policy editor's form, and the rules it stands for (grand design §1.4).
// No React. A policy read into the form and written back is the same JSON: what
// the form has no field for is carried along, never dropped.

import type { PolicyMatch, PolicyProblem, PolicyRule, StoragePool } from "@saas/contracts/placement";
import type { StorageConnection } from "@saas/contracts/photos";

export type Field = Exclude<keyof PolicyMatch, "any">;
export type Unit = "B" | "KB" | "MB" | "GB";
const UNITS: Record<Unit, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

export interface Condition {
  field: Field;
  value: string;
  /** With a size. */
  unit?: Unit;
}
export type LockMode = NonNullable<PolicyRule["lock"]>["mode"];
export interface RuleForm {
  /** For React, and for telling two rules apart that say the same. */
  key: string;
  /** None: every photo. */
  conditions: Condition[];
  copies: { pool: string; count: string }[];
  spread: PolicyRule["spread"] | undefined;
  /** The copy in one of its pools cannot be deleted for so long. */
  lock: { pool: string; days: string; mode: LockMode } | null;
  /** Kept in pieces, any `k` of which give the photo back. */
  pieces: { pool: string; k: string; m: string } | null;
  /** What this page has no field for, such as a rule written through the API. */
  more: Record<string, unknown>;
  /** The same, among what the rule matches. */
  moreMatch: Record<string, unknown>;
}

export const FIELDS: Record<Field, { label: string; start: string }> = {
  kind: { label: "Kind", start: "video" },
  favourite: { label: "Favourite", start: "true" },
  album: { label: "In the album", start: "" },
  owner: { label: "Added by", start: "" },
  age_gt_days: { label: "Taken more than (days ago)", start: "365" },
  size_gt: { label: "Larger than", start: "100" },
  size_lt: { label: "Smaller than", start: "10" },
  mime: { label: "File type", start: "image/jpeg" },
};
export const KINDS: Record<NonNullable<PolicyMatch["kind"]>, string> = { image: "Photos", video: "Videos", raw: "RAW photos", live: "Live photos", thumbnail: "Thumbnails" };
export const SPREAD_LABEL: Record<NonNullable<PolicyRule["spread"]>, { label: string; help: string }> = {
  provider: { label: "Different services", help: "No two copies with one company, where there is a choice." },
  account: { label: "Different accounts", help: "Two copies may be with one company, in different accounts." },
  location: { label: "Different places", help: "By “Where it is” in each connection’s settings." },
};
const MAX_LOCK_DAYS = 3650;
const MAX_PIECES = 30;
/** What a rule for thumbnails cannot ask: these are the photo's own. */
const NOT_FOR_THUMBNAILS: Field[] = ["mime", "size_gt", "size_lt"];

let made = 0;
const newKey = () => `r${++made}`;

/** The unit a size reads best in, of those that write it exactly with two decimals at most. */
const largestUnit = (n: number): Unit => (["GB", "MB", "KB"] as const).find((u) => n >= UNITS[u] && ((n / UNITS[u]) * 100) % 1 === 0) ?? "B";

export function formOf(rules: PolicyRule[]): RuleForm[] {
  return rules.map((r) => {
    const { match, copies, spread, lock, erasure, ...rest } = r as PolicyRule & Record<string, unknown>;
    const more: Record<string, unknown> = { ...rest, ...(lock === null ? { lock } : {}), ...(erasure === null ? { erasure } : {}) };
    const conditions: Condition[] = [];
    const moreMatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(match)) {
      if (k === "any") continue;
      if (!Object.hasOwn(FIELDS, k)) moreMatch[k] = v;
      else if (k === "size_gt" || k === "size_lt") conditions.push({ field: k, value: String((v as number) / UNITS[largestUnit(v as number)]), unit: largestUnit(v as number) });
      else conditions.push({ field: k as Field, value: String(v) });
    }
    return { key: newKey(), conditions, copies: copies.map((c) => ({ pool: c.pool, count: String(c.count) })), spread, more, moreMatch, lock: lock ? { ...lock, days: String(lock.days) } : null, pieces: erasure ? { pool: erasure.pool, k: String(erasure.k), m: String(erasure.m) } : null };
  });
}

export const newRule = (pool: string): RuleForm => ({ key: newKey(), conditions: [], copies: [{ pool, count: "1" }], spread: undefined, lock: null, pieces: null, more: {}, moreMatch: {} });

const whole = (s: string): number | null => (/^\d{1,15}$/.test(s.trim()) ? Number(s.trim()) : null);

/** What is wrong, by where: `0.copies.1.count`, `0.conditions.2`, `0`. */
export type Problems = Record<string, string>;

/** The rules a form stands for, or everything that keeps it from being any. */
export function rulesOf(form: RuleForm[]): { rules: PolicyRule[] } | { problems: Problems } {
  const problems: Problems = {};
  if (form.length === 0) problems[""] = "A policy needs at least one rule.";
  const rules = form.map((f, i): PolicyRule => {
    const match: Record<string, unknown> = {};
    const thumbnails = f.conditions.some((c) => c.field === "kind" && c.value === "thumbnail");
    f.conditions.forEach((c, j) => {
      const at = `${i}.conditions.${j}`;
      if (c.field in match) problems[at] = "This is in the rule already.";
      if (thumbnails && NOT_FOR_THUMBNAILS.includes(c.field)) problems[at] = "This does not go with thumbnails.";
      if (c.field === "favourite") match.favourite = c.value === "true";
      else if (c.field === "age_gt_days") {
        const n = whole(c.value);
        if (n === null || n > 36_500) problems[at] = "Enter a whole number of days, up to 36,500.";
        match.age_gt_days = n;
      } else if (c.field === "size_gt" || c.field === "size_lt") {
        const typed = Number(c.value.trim().replace(",", "."));
        const n = Math.round(typed * UNITS[c.unit ?? "MB"]);
        if (!c.value.trim() || !Number.isSafeInteger(n) || n < (c.field === "size_lt" ? 1 : 0)) problems[at] = "Enter a size.";
        match[c.field] = n;
      } else {
        if (!c.value.trim()) problems[at] = c.field === "album" ? "Choose an album." : c.field === "owner" ? "Choose a person." : "Enter a file type.";
        else if (c.field === "mime" && !/^[a-z]+\/(?:\*|[a-z0-9.+-]+)$/.test(c.value.trim())) problems[at] = "Write it like image/jpeg, or image/* for every kind of picture.";
        match[c.field] = c.value.trim();
      }
    });
    Object.assign(match, f.moreMatch);
    if (Object.keys(match).length === 0) match.any = true;
    if (f.copies.length === 0 && !f.pieces) problems[`${i}.copies`] = "A rule asks for at least one copy.";
    const copies = f.copies.map((c, j) => {
      const n = whole(c.count);
      if (n === null || n < 1 || n > 10) problems[`${i}.copies.${j}.count`] = "1 to 10.";
      if (!c.pool) problems[`${i}.copies.${j}.pool`] = "Choose a pool.";
      return { pool: c.pool, count: n ?? 0 };
    });
    if (copies.reduce((n, c) => n + c.count, 0) > 10) problems[`${i}.copies`] = "At most 10 copies in all.";
    const lock = f.lock && { pool: f.lock.pool, days: whole(f.lock.days) ?? 0, mode: f.lock.mode };
    if (lock) {
      if (lock.days < 1 || lock.days > MAX_LOCK_DAYS) problems[`${i}.lock.days`] = "1 to 3,650 days.";
      if (!copies.some((c) => c.pool === lock.pool)) problems[`${i}.lock.pool`] = "Choose a pool that this rule keeps a copy in.";
      if (thumbnails) problems[`${i}.lock`] = "This does not go with thumbnails.";
    }
    const erasure = f.pieces && { pool: f.pieces.pool, k: whole(f.pieces.k) ?? 0, m: whole(f.pieces.m) ?? 0 };
    if (erasure) {
      if (!erasure.pool) problems[`${i}.erasure.pool`] = "Choose a pool.";
      if (erasure.k < 2) problems[`${i}.erasure.k`] = "2 or more.";
      if (erasure.m < 1) problems[`${i}.erasure.m`] = "1 or more.";
      if (erasure.k + erasure.m > MAX_PIECES) problems[`${i}.erasure`] = `At most ${MAX_PIECES} pieces in all.`;
      if (thumbnails) problems[`${i}.erasure`] = "This does not go with thumbnails.";
    }
    return { match: match as PolicyMatch, copies, ...(f.spread ? { spread: f.spread } : {}), ...(lock ? { lock } : {}), ...(erasure ? { erasure } : {}), ...f.more };
  });
  return Object.keys(problems).length ? { problems } : { rules };
}

/** Where the API says something is wrong, as this form names places. */
export function serverProblems(list: PolicyProblem[], form: RuleForm[]): Problems {
  const out: Problems = {};
  for (const p of list) {
    const m = /^rules\[(\d+)\](?:\.(copies)(?:\[(\d+)\](?:\.(pool|count))?)?|\.(lock|erasure)(?:\.(\w+))?|\.match\.(\w+)|.*)?$/.exec(p.at);
    if (!m) {
      out[""] = `${p.at}: ${p.problem}`;
      continue;
    }
    const [, i, copies, j, part, extra, of, field] = m;
    const at = field ? form[Number(i)]?.conditions.findIndex((c) => c.field === field) : -1;
    const key = extra ? [i, extra, of].filter((x) => x !== undefined).join(".") : copies ? [i, "copies", j, part].filter((x) => x !== undefined).join(".") : at !== undefined && at >= 0 ? `${i}.conditions.${at}` : i!;
    out[key] = sentence(p.problem);
  }
  return out;
}
const sentence = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`;

/** The API's warnings, each with the rule it is about. */
export function warningText(w: PolicyProblem): string {
  const i = /^rules\[(\d+)\]/.exec(w.at)?.[1];
  return i === undefined ? sentence(w.problem) : `Rule ${Number(i) + 1}: ${sentence(w.problem)}`;
}

export interface Names {
  pool: (id: string) => string;
  album: (id: string) => string;
  person: (id: string) => string;
}

/** A rule in a sentence, for lists: "Videos larger than 1 GB: 2 copies in Ours, 1 in Off site." */
export function ruleText(rule: PolicyRule, names: Names): string {
  const f = formOf([rule])[0]!;
  const said = f.conditions.map((c) => {
    switch (c.field) {
      case "kind":
        return KINDS[c.value as keyof typeof KINDS].toLowerCase().replace("raw", "RAW");
      case "favourite":
        return c.value === "true" ? "favourites" : "not favourites";
      case "album":
        return `in ${names.album(c.value)}`;
      case "owner":
        return `added by ${names.person(c.value)}`;
      case "age_gt_days":
        return `taken more than ${Number(c.value).toLocaleString("en-US")} days ago`;
      case "size_gt":
        return `larger than ${c.value} ${c.unit}`;
      case "size_lt":
        return `smaller than ${c.value} ${c.unit}`;
      case "mime":
        return c.value;
    }
  });
  const what = said.length ? said.join(", ") : "every photo";
  const copies = rule.copies.map((c, i) => `${c.count}${i === 0 ? ` ${c.count === 1 ? "copy" : "copies"}` : ""} in ${names.pool(c.pool)}`).join(", ");
  const pieces = rule.erasure ? `pieces in ${names.pool(rule.erasure.pool)}, any ${rule.erasure.k} of ${rule.erasure.k + rule.erasure.m} enough` : "";
  const lock = rule.lock ? `. The copy in ${names.pool(rule.lock.pool)} is locked for ${rule.lock.days === 1 ? "1 day" : `${rule.lock.days.toLocaleString("en-US")} days`}${rule.lock.mode === "compliance" ? ", and nobody can take that back" : ""}` : "";
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}: ${[copies, pieces].filter(Boolean).join("; ")}${lock}.`;
}

export type HardLock = PolicyRule & { lock: NonNullable<PolicyRule["lock"]> };
/** The rules with a lock nobody can take off. */
export const hardLocks = (rules: PolicyRule[]): HardLock[] => rules.filter((r): r is HardLock => r.lock?.mode === "compliance");

/**
 * The locks a person says yes to before a policy is saved. The first rule that
 * fits a photo decides, so any change to any rule, their order, or which
 * libraries the policy is for can lock other photos: then all of them are asked about.
 */
export const locksToAccept = (now: { rules: PolicyRule[]; isDefault: boolean }, before: { rules: PolicyRule[]; isDefault: boolean } | null): HardLock[] =>
  before && before.isDefault === now.isDefault && sameRules(now.rules, before.rules) ? [] : hardLocks(now.rules);

/** Of those, the ones whose copies are where something is about to move: on a connection, in a pool, or anywhere. */
export const locksWhere = (policies: { rules: PolicyRule[] }[], pools: Pick<StoragePool, "id" | "connectionIds">[], at: { connection?: string; pool?: string }): HardLock[] =>
  policies.flatMap((p) => hardLocks(p.rules)).filter((r) => (at.pool === undefined || r.lock.pool === at.pool) && (at.connection === undefined || pools.some((p) => p.id === r.lock.pool && p.connectionIds.includes(at.connection!))));

export interface Preset {
  id: "one" | "two" | "three";
  label: string;
  help: string;
  copies: number;
}
export const PRESETS: Preset[] = [
  { id: "one", label: "One copy", help: "Uses the least space. If that storage fails, the photos are gone.", copies: 1 },
  { id: "two", label: "Two services", help: "Two copies, with two different companies where you have them.", copies: 2 },
  { id: "three", label: "3-2-1", help: "Three copies, on as many different services as you have, at least one away from home.", copies: 3 },
];
export const ALL_POOL = "All storage";

/** Connections a pool for everything would hold. */
export const usable = (all: StorageConnection[]): StorageConnection[] => all.filter((c) => c.state === "active" || c.state === "paused");
/** A pool there is already that holds them all. */
export const poolOfAll = (pools: StoragePool[], all: StorageConnection[]): StoragePool | undefined => pools.find((p) => usable(all).every((c) => p.connectionIds.includes(c.id)));
export const presetRules = (p: Preset, poolId: string): PolicyRule[] => [{ match: { any: true }, copies: [{ pool: poolId, count: p.copies }], ...(p.copies > 1 ? { spread: "provider" as const } : {}) }];

export const sameRules = (a: PolicyRule[], b: PolicyRule[]): boolean => JSON.stringify(a) === JSON.stringify(b);
