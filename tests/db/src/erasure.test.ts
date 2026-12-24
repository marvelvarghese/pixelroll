import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { createSqlExecutor, type D1Binding } from "@saas/db/d1";
import { erasePerson, eraseWorkspace, KEPT_OF_WORKSPACE, UNTIL_DONE, sweepSecurityEvents, WORKSPACE_TABLES } from "@saas/db/erasure";

// The schema as the migrations make it, filled whatever its rules say: then
// every cell of every table is searched for the person, so that a table added
// later is searched too.

const ROOT = new URL("../../../packages/db/src/migrations/", import.meta.url);
const ME = "11111111-1111-4111-8111-111111111111";
const YOU = "22222222-2222-4222-8222-222222222222";
const [MINE, OURS] = ["aaaaaaaa-1111-4111-8111-111111111111", "bbbbbbbb-1111-4111-8111-111111111111"];
const pub = (id: string) => `usr_${id.replaceAll("-", "")}`;
const mail = (id: string) => (id === ME ? "me@example.com" : "you@example.com");
/** Columns that name a person, by their id or by their address. */
const PERSON = /^(user_id|subject_id|actor_id|recipient_subject_id|created_by|revoked_by|invited_by)$/;
const ADDRESS = /^(email|email_lower|recipient_address|address)$/;

interface Col { name: string; type: string; pk: number }
function world() {
  const db = new DatabaseSync(":memory:");
  for (const d of readdirSync(ROOT).filter((x) => /^\d/.test(x)).sort()) db.exec(readFileSync(new URL(`${d}/up.sql`, ROOT), "utf8"));
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((t) => t.name).filter((t) => t !== "_migrations_applied" && t !== "billing_plans");
  const cols = (t: string) => db.prepare(`SELECT name, type, pk FROM pragma_table_info('${t}')`).all() as unknown as Col[];
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  let n = 0;
  /** In each table a row of this person in this workspace, once with each way to write their id. */
  const put = (user: string, org: string) => {
    for (const t of tables) for (const id of [user, pub(user)]) {
      if (t === "identity_users" && id !== user) continue;
      if (/^identity_(sessions|devices|app_codes|login_challenges|auth_identities|deletions)$/.test(t) && id !== user) continue;
      const values = cols(t).map((c) => {
        if (t === "identity_users" && c.name === "id") return user;
        if (t === "membership_organizations" && c.name === "id") return org;
        if (c.name === "id") return `${t}-${++n}`;
        if (c.name === "org_id" || c.name === "target_org_id") return org;
        if (c.name === "connection_id") return `con-${org}`;
        if (PERSON.test(c.name)) return id;
        if (ADDRESS.test(c.name)) return mail(user);
        // What we write ourselves about somebody. What people write in their own descriptions is theirs.
        if (t.startsWith("events_") && (c.name === "payload" || c.name === "description")) return `{"by":"${id}","to":"${mail(user)}"}`;
        return /INT/i.test(c.type) ? ++n : `v${++n}`;
      });
      db.prepare(`INSERT OR IGNORE INTO ${t} (${cols(t).map((c) => `"${c.name}"`).join(", ")}) VALUES (${values.map(() => "?").join(", ")})`).run(...(values as never[]));
    }
    const c = cols("integrations_connections");
    db.prepare(`INSERT OR IGNORE INTO integrations_connections (${c.map((x) => `"${x.name}"`).join(", ")}) VALUES (${c.map(() => "?").join(", ")})`).run(...(c.map((x) => (x.name === "id" ? `con-${org}` : x.name === "org_id" ? org : x.name === "created_by" ? user : `c${++n}`)) as never[]));
  };
  const ready = () => db.exec("PRAGMA ignore_check_constraints = OFF; PRAGMA foreign_keys = ON");
  /** Where any of these words is, in any cell. */
  const find = (...words: string[]) => tables.flatMap((t) => (db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]).flatMap((r) => Object.entries(r).filter(([, v]) => typeof v === "string" && words.some((w) => v.toLowerCase().includes(w))).map(([k]) => `${t}.${k}`)));
  const binding = { batch: async (l: { all(): Promise<unknown> }[]) => { db.exec("BEGIN"); try { const out = []; for (const x of l) out.push(await x.all()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } }, prepare(sql: string) { let b: unknown[] = []; const s = { bind: (...v: unknown[]) => ((b = v), s), all: async () => ({ results: db.prepare(sql).all(...(b as never[])), success: true }) }; return s; } } as unknown as D1Binding;
  return { db, tables, cols, put, ready, find, x: createSqlExecutor(binding) };
}
const wordsOf = (id: string) => [id, pub(id), mail(id)];

describe("a workspace, erased", () => {
  it("is in no table but those kept on purpose, and the other is as it was", async () => {
    const w = world();
    w.put(ME, MINE);
    w.put(YOU, OURS);
    w.ready();
    const other = w.find(OURS).length;
    await eraseWorkspace(w.x, MINE);
    expect([...new Set(w.find(MINE).map((c) => c.split(".")[0]))].sort()).toEqual([...KEPT_OF_WORKSPACE, ...UNTIL_DONE].sort());
    expect(w.find(OURS).length).toBe(other);
    // What is kept says nothing of the person.
    for (const t of KEPT_OF_WORKSPACE) expect(w.find(...wordsOf(ME)).filter((c) => c.startsWith(t))).toEqual([]);
    await eraseWorkspace(w.x, MINE);
  });

  it("names every table that says whose workspace it is", () => {
    const w = world();
    const having = w.tables.filter((t) => w.cols(t).some((c) => c.name === "org_id"));
    expect([...WORKSPACE_TABLES, ...KEPT_OF_WORKSPACE, ...UNTIL_DONE].sort()).toEqual(having.sort());
  });
});

describe("deleting many", () => {
  it("what points at a row is found without reading the whole table", () => {
    const w = world();
    // Few, and for one workspace only.
    const small = ["projects_environments.project_id"];
    const scans = w.tables.flatMap((t) => (w.db.prepare(`SELECT "table" AS too, "from" AS col FROM pragma_foreign_key_list('${t}')`).all() as { too: string; col: string }[]).filter((f) => (w.db.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM ${t} WHERE ${f.col} = ?`).all("x") as { detail: string }[]).some((p) => p.detail.startsWith("SCAN"))).map((f) => `${t}.${f.col}`));
    expect(scans).toEqual(small);
  });
});

describe("a person, erased", () => {
  it("is in no cell of any table, and the others are as they were", async () => {
    const w = world();
    // Both in the same workspace, which goes on.
    w.put(ME, OURS);
    w.put(YOU, OURS);
    w.ready();
    expect(new Set(w.find(...wordsOf(ME)).map((c) => c.split(".")[0])).size).toBeGreaterThan(25);
    const others = w.find(...wordsOf(YOU));
    await erasePerson(w.x, ME);
    expect(w.find(...wordsOf(ME)).filter((c) => !KEPT_OF_WORKSPACE.some((t) => c.startsWith(t)))).toEqual([]);
    expect(w.find(...wordsOf(YOU))).toEqual(others);
    await erasePerson(w.x, ME);
  });

  it("every column that looks like a person is known here", () => {
    const w = world();
    const looks = w.tables.flatMap((t) => w.cols(t).filter((c) => /user_id|subject_id|actor_id|_by$|email|address/.test(c.name) && !PERSON.test(c.name) && !ADDRESS.test(c.name)).map((c) => `${t}.${c.name}`));
    expect(looks).toEqual([]);
  });

  it("that something happened is forgotten after its time", async () => {
    const w = world();
    w.db.prepare("INSERT INTO identity_security_events (id, event_type, outcome, occurred_at, metadata) VALUES ('old', 'session.created', 'success', '2026-01-01T00:00:00.000Z', '{}'), ('new', 'session.created', 'success', '2026-12-01T00:00:00.000Z', '{}')").run();
    await sweepSecurityEvents(w.x, new Date("2026-06-01T00:00:00.000Z"));
    expect(w.db.prepare("SELECT id FROM identity_security_events").all()).toEqual([{ id: "new" }]);
  });
});
