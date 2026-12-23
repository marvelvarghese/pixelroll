import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleAiCustody } from "@integrations-worker/ai-custody";

// The keys photos-worker keeps here: a model's, and that of a server photos are
// imported from. One kind is never given out as the other.

type Db = { exec(sql: string): void; prepare(sql: string): { run(...p: unknown[]): { changes: number | bigint }; all(...p: unknown[]): unknown[] } };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (p: string) => Db };
const migration = (id: string) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/db/src/migrations", id, "up.sql"), "utf8");
const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const OTHER = "org_00000000000000000000000000000001";

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(migration("240_integrations_ai_grants"));
  db.exec(migration("280_integrations_import_grants"));
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    first: async () => db.prepare(sql).all(...params)[0] ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  const env = { ENVIRONMENT: "test", PLATFORM_DB: { prepare: (sql: string) => stmt(sql) }, STORAGE_CREDENTIALS_KEY: "a".repeat(64) };
  const call = async (path: string, body: unknown, caller = "photos-worker"): Promise<[number, Record<string, unknown> | undefined]> => {
    const url = `https://integrations.internal/v1/internal/${path}`;
    const res = (await handleAiCustody(new URL(url).pathname, new Request(url, { method: "POST", headers: { "x-internal-caller": caller }, body: JSON.stringify(body) }), env as never, "r"))!;
    return [res.status, ((await res.json()) as { data?: Record<string, unknown> }).data];
  };
  const store = async (kind: string) => String((await call(kind, { orgId: ORG, actorId: "usr_1", provider: "immich", secrets: { apiKey: "the-key-itself" } }))[1]!.ref);
  return { db, call, store };
}

it("keeps an import's key encrypted, gives it to its workspace's import only, and erases it", async () => {
  const w = world();
  const ref = await w.store("import-credentials");
  expect(ref).toMatch(/^iim_[0-9a-f]{32}$/);
  expect(JSON.stringify(w.db.prepare("SELECT * FROM integrations_import_grants").all())).not.toContain("the-key-itself");
  expect(await w.call(`import-credentials/${ref}/mint`, { orgId: ORG })).toEqual([200, { provider: "immich", secrets: { apiKey: "the-key-itself" } }]);
  expect((await w.call(`import-credentials/${ref}/mint`, { orgId: OTHER }))[0]).toBe(404);
  expect((await w.call(`import-credentials/${ref}/mint`, { orgId: ORG }, "storage-hub-worker"))[0]).toBe(404);
  expect((await w.call(`import-credentials/${ref}/revoke`, { orgId: OTHER }))[0]).toBe(404);
  expect((await w.call(`import-credentials/${ref}/revoke`, { orgId: ORG }))[0]).toBe(200);
  expect(w.db.prepare("SELECT status, envelope FROM integrations_import_grants").all()).toEqual([expect.objectContaining({ status: "revoked", envelope: "{}" })]);
  expect((await w.call(`import-credentials/${ref}/mint`, { orgId: ORG }))[0]).toBe(404);
});

it("never gives out one kind of key as the other", async () => {
  const w = world();
  const [model, server] = [await w.store("ai-credentials"), await w.store("import-credentials")];
  for (const [path, ref] of [["ai-credentials", server], ["import-credentials", model]] as const) {
    for (const act of ["mint", "revoke"]) expect((await w.call(`${path}/${ref}/${act}`, { orgId: ORG }))[0]).toBe(404);
  }
  expect((await w.call(`ai-credentials/${model}/mint`, { orgId: ORG }))[0]).toBe(200);
});
