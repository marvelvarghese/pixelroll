import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { manifest } from "@saas/db/manifest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..", "packages/db/src/migrations");
const ID = "260_billing_free_six_people";
const sql = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

/** Workspaces as they are before the Free plan lets in six people. */
function before() {
  const db = new DatabaseSync(":memory:");
  const at = manifest.migrations.findIndex((m) => m.id === ID);
  for (const m of manifest.migrations.slice(0, at)) db.exec(sql(m.path));
  for (const code of ["free", "pro"]) db.prepare("INSERT INTO billing_plans (id, code, name) VALUES (?, ?, ?)").run(`plan_${code}`, code, code);
  const row = (org: string, plan: string | null, limit: number | null, over: { source?: string; key?: string; type?: string } = {}) => {
    if (plan) db.prepare("INSERT INTO billing_subscriptions (id, org_id, billing_customer_id, plan_id) VALUES (?, ?, 'c', ?)").run(`sub_${org}`, org, `plan_${plan}`);
    db.prepare("INSERT INTO billing_entitlements (id, org_id, subscription_id, entitlement_key, value_type, limit_value, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'then')").run(`ent_${org}`, org, plan ? `sub_${org}` : null, over.key ?? "limit.members", over.type ?? "quantity", limit, over.source ?? "plan");
  };
  const all = () => Object.fromEntries((db.prepare("SELECT org_id, limit_value, updated_at FROM billing_entitlements").all() as { org_id: string; limit_value: number | null; updated_at: string }[]).map((r) => [r.org_id, [r.limit_value, r.updated_at === "then"]]));
  return { db, row, all, run: () => db.exec(sql(`${ID}/up.sql`)) };
}

test("a workspace on the Free plan goes from five people to six, and nothing else changes", () => {
  const w = before();
  w.row("free", "free", 5);
  w.row("override", "free", 5, { source: "override" });
  w.row("pro", "pro", 5);
  w.row("other", "free", 10);
  w.row("none", "free", null);
  w.row("projects", "free", 5, { key: "limit.projects" });
  w.row("by_hand", null, 5);
  w.run();
  const after = { free: [6, false], override: [5, true], pro: [5, true], other: [10, true], none: [null, true], projects: [5, true], by_hand: [5, true] };
  expect(w.all()).toEqual(after);
  const stamp = w.db.prepare("SELECT updated_at AS at FROM billing_entitlements WHERE org_id = 'free'").get();
  w.run();
  expect(w.all()).toEqual(after);
  expect(w.db.prepare("SELECT updated_at AS at FROM billing_entitlements WHERE org_id = 'free'").get()).toEqual(stamp);
});

test("a row left from another workspace's subscription is not taken for one of the Free plan", () => {
  const w = before();
  w.row("a", "free", 5);
  w.db.prepare("INSERT INTO billing_entitlements (id, org_id, subscription_id, entitlement_key, value_type, limit_value) VALUES ('x', 'b', 'sub_a', 'limit.members', 'quantity', 5)").run();
  w.run();
  expect(w.db.prepare("SELECT limit_value AS n FROM billing_entitlements WHERE org_id = 'b'").get()).toEqual({ n: 5 });
});
