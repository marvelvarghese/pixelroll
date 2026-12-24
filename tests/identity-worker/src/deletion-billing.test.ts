/// <reference types="@cloudflare/workers-types" />
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { handleAccountDeleted } from "../../../apps/billing-worker/src/handlers/account-deleted";
import { route } from "../../../apps/billing-worker/src/router";
import type { BillingProviderRegistry } from "../../../apps/billing-worker/src/billing-provider/registry";
import type { Env } from "../../../apps/billing-worker/src/env";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { closeAccount } from "@saas/db/erasure";

// The subscription of a workspace that ends with a deleted account (PXN-2).

const ROOT = new URL("../../../packages/db/src/migrations/", import.meta.url);
const ORG = "2f65ddde-1f5b-4e93-8c0b-80e030e31229";
const PUB = "org_2f65ddde1f5b4e938c0b80e030e31229";
const NOW = new Date("2026-12-24T12:00:00.000Z");

async function world(paid = true) {
  const db = new DatabaseSync(":memory:");
  for (const d of readdirSync(ROOT).filter((x) => /^\d/.test(x)).sort()) db.exec(readFileSync(new URL(`${d}/up.sql`, ROOT), "utf8"));
  const prepare = (sql: string) => { let b: unknown[] = []; const s = { bind: (...v: unknown[]) => ((b = v), s), all: async () => ({ results: db.prepare(sql).all(...(b as never[])), success: true }) }; return s; };
  const PLATFORM_DB = { prepare, batch: async (l: { all(): Promise<unknown> }[]) => { const out = []; for (const x of l) out.push(await x.all()); return out; } };
  db.exec(`INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES ('ana', 'a@example.com', 'a@example.com', 'x', 'x');
    INSERT INTO membership_organizations (id, name, slug, slug_lower, created_at, updated_at) VALUES ('${ORG}', 'W', 'w', 'w', 'x', 'x');
    INSERT INTO membership_organization_members (id, org_id, subject_id, created_at, updated_at) VALUES ('m', '${ORG}', 'usr_ana', 'x', 'x');`);
  if (paid) {
    const cols = db.prepare("SELECT name, type, \"notnull\" AS nn, dflt_value AS d FROM pragma_table_info('billing_subscriptions')").all() as { name: string; type: string; nn: number; d: unknown }[];
    const v = (n: string) => ({ id: "sub", org_id: ORG, status: "active", provider_subscription_id: "ps_1", plan_id: "plan_pro" })[n];
    const use = cols.filter((c) => v(c.name) !== undefined || (c.nn && c.d === null));
    db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
    db.prepare(`INSERT INTO billing_subscriptions (${use.map((c) => c.name).join(", ")}) VALUES (${use.map(() => "?").join(", ")})`).run(...(use.map((c) => v(c.name) ?? "x") as never[]));
  }
  const env = { ENVIRONMENT: "test", PLATFORM_DB } as unknown as Env;
  const close = () => closeAccount(createSqlExecutor(PLATFORM_DB as unknown as D1Binding), { id: "d", userId: "ana", files: "keep", now: NOW, undoDays: 0 });
  const asked: string[] = [];
  const provider = (answers: (number | Error)[]): BillingProviderRegistry =>
    ({ resolve: () => ({ ok: true, provider: { endSubscriptions: async (id: string) => { asked.push(id); const a = answers.shift() ?? 0; if (a instanceof Error) throw a; return a; } } }) }) as unknown as BillingProviderRegistry;
  const none = { resolve: () => ({ ok: false, reason: "not_configured" }) } as unknown as BillingProviderRegistry;
  const end = async (registry: BillingProviderRegistry) => {
    const r = await handleAccountDeleted(new Request("https://b", { method: "POST" }), env, "req", ORG, { registry, now: NOW });
    return [r.status, ((await r.json()) as { data?: { done: boolean } }).data?.done];
  };
  return { env, close, provider, none, end, asked };
}

describe("a workspace that ends", () => {
  it("is charged no more only when its account is deleted; the provider is asked until it has none left", async () => {
    const w = await world();
    expect(await w.end(w.provider([1]))).toEqual([409, undefined]);
    expect(w.asked).toEqual([]);
    await w.close();
    expect(await w.end(w.provider([1, 0]))).toEqual([200, true]);
    expect(w.asked).toEqual([PUB, PUB]);
    // What we know of it does not count: it is asked again all the same.
    expect(await w.end(w.provider([]))).toEqual([200, true]);
  });

  it("is not done when the provider does not say so, or cannot be asked about something paid", async () => {
    const w = await world();
    await w.close();
    expect(await w.end(w.provider([new Error("down")]))).toEqual([502, undefined]);
    expect(await w.end(w.none)).toEqual([503, undefined]);
    const free = await world(false);
    await free.close();
    expect(await free.end(free.none)).toEqual([200, true]);
  });

  it("only identity-worker may ask", async () => {
    const w = await world();
    for (const caller of [undefined, "membership-worker", "api-edge"]) {
      const r = await route(new Request(`https://b/v1/internal/billing/organizations/${PUB}:ended`, { method: "POST", headers: caller ? { "x-internal-caller": caller } : {} }), w.env);
      expect(r.status).toBe(403);
    }
  });
});
