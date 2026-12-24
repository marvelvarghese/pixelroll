import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { handleGrantsEnded, handleOAuthCallback, handleOAuthStart } from "@integrations-worker/storage-custody";
import type { Env } from "@integrations-worker/env";

// What a person gave at a provider, once their workspace ended with their account (PXN-2).

interface Db { exec(s: string): void; prepare(s: string): { all(...p: unknown[]): Record<string, unknown>[]; run(...p: unknown[]): { changes: number | bigint } } }
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => Db };
const ROOT = new URL("../../../packages/db/src/migrations/", import.meta.url);
const uuid = (org: string) => org.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const [ENDS, GOES_ON] = ["org_588df0a755204f96a6bf0da326e9daa0", "org_00000000000000000000000000000001"];

function world() {
  const db = new DatabaseSync(":memory:");
  for (const d of readdirSync(ROOT).filter((x) => /^\d/.test(x)).sort()) db.exec(readFileSync(new URL(`${d}/up.sql`, ROOT), "utf8"));
  const stmt = (sql: string, params: unknown[] = []): Record<string, unknown> => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  const id = (p: string) => ({ [`${p}_CLIENT_ID`]: "cid", [`${p}_CLIENT_SECRET`]: "cs" });
  const env = { ENVIRONMENT: "test", PLATFORM_DB: { prepare: (s: string) => stmt(s) }, STORAGE_CREDENTIALS_KEY: "a".repeat(64), PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test", ...id("GOOGLE_DRIVE"), ...id("DROPBOX"), ...id("BOX"), ...id("ONEDRIVE") } as unknown as Env;
  const grant = async (org: string, provider: string, email: string) => {
    const body = { orgId: org, actorId: "usr_1", returnTo: "/storage" };
    const { data } = (await (await handleOAuthStart(provider, new Request("https://i/", { method: "POST", body: JSON.stringify(body) }), env, "r")).json()) as { data: { url: string } };
    const state = new URL(data.url).searchParams.get("state")!;
    const claims = `x.${btoa(JSON.stringify({ email }))}.y`;
    const answers = async (u: string) => Response.json(/get_current_account/.test(u) ? { email } : /users\/me/.test(u) ? { login: email } : { access_token: `at-${provider}-${email}`, refresh_token: `rt-${provider}-${email}`, expires_in: 1, id_token: claims, scope: "account_info.read files.metadata.read files.content.read files.content.write Files.ReadWrite.AppFolder https://www.googleapis.com/auth/drive.file" });
    const res = await handleOAuthCallback(provider, new Request(`https://api.test/ingress/${provider}/callback?code=c&state=${state}`), env, "r", answers);
    expect(res.headers.get("location")).toContain("isc_");
  };
  const close = () => {
    db.exec(`INSERT INTO membership_organizations (id, name, slug, slug_lower, status, created_at, updated_at) VALUES ('${uuid(ENDS)}', 'W', 'w', 'w', 'deleted', 'x', 'x');
      INSERT INTO identity_deletions (id, user_id, asked_at, run_after, next_at) VALUES ('d', 'u', '2026-01-01', '2026-01-01', '2026-01-01');
      INSERT INTO identity_deletion_workspaces (deletion_id, org_id, ends) VALUES ('d', '${uuid(ENDS)}', 1);`);
  };
  const calls: [string, string, string | null][] = [];
  const provider = (answer: (u: string) => Response = () => new Response(null)) => async (u: string, i?: RequestInit) => {
    calls.push([u, String(i?.body ?? ""), new Headers(i?.headers).get("authorization")]);
    return u.endsWith("/token") ? Response.json({ access_token: "fresh", expires_in: 100 }) : answer(u);
  };
  const end = (fetchFn: ReturnType<typeof provider>, org = ENDS, by = "identity-worker") => handleGrantsEnded(org, new Request("https://i/", { method: "POST", headers: { "x-internal-actor": by } }), env, "r", fetchFn);
  return { grant, close, calls, provider, end };
}

describe("grants of a workspace that ended", () => {
  it("are taken back at Google, Dropbox and Box, and only with a deleted account", async () => {
    const w = world();
    for (const p of ["google-drive", "dropbox", "box", "onedrive"]) await w.grant(ENDS, p, "ana@example.com");
    expect((await w.end(w.provider())).status).toBe(409);
    w.close();
    expect((await w.end(w.provider(), GOES_ON)).status).toBe(409);
    expect((await w.end(w.provider(), ENDS, "storage-hub-worker")).status).toBe(404);
    expect(w.calls).toEqual([]);
    const said = console.warn;
    console.warn = () => undefined;
    const res = await w.end(w.provider());
    console.warn = said;
    // Microsoft has no such call for one app.
    expect(((await res.json()) as { data: unknown }).data).toEqual({ done: true, taken: 3, not: 1 });
    const revokes = w.calls.filter(([u]) => !u.endsWith("/token")).sort();
    expect(revokes).toEqual([
      ["https://api.box.com/oauth2/revoke", "client_id=cid&client_secret=cs&token=rt-box-ana%40example.com", null],
      ["https://api.dropboxapi.com/2/auth/token/revoke", "", "Bearer fresh"],
      ["https://oauth2.googleapis.com/revoke", "token=rt-google-drive-ana%40example.com", null],
    ].sort());
  });

  it("stay where another workspace has the same account, for that would lose it", async () => {
    const w = world();
    await w.grant(ENDS, "google-drive", "ana@example.com");
    await w.grant(GOES_ON, "google-drive", "Ana@example.com");
    await w.grant(GOES_ON, "box", "ana@example.com");
    w.close();
    expect((await w.end(w.provider())).status).toBe(200);
    expect(w.calls).toEqual([]);
  });

  it("a provider that refuses, or is not there, keeps nothing waiting and names nobody", async () => {
    const w = world();
    await w.grant(ENDS, "google-drive", "ana@example.com");
    await w.grant(ENDS, "box", "ana@example.com");
    w.close();
    const log: string[] = [];
    const said = console.warn;
    console.warn = (...a: unknown[]) => void log.push(a.join(" "));
    const res = await w.end(w.provider((u) => { if (/box/.test(u)) throw new TypeError("down"); return new Response("no", { status: 400 }); }));
    console.warn = said;
    expect([res.status, ((await res.json()) as { data: unknown }).data]).toEqual([200, { done: true, taken: 0, not: 2 }]);
    expect(log.join()).not.toMatch(/example\.com|rt-|org_/);
  });
});
