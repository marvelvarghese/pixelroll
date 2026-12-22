import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { photosShardsFromWiring } from "../../../packages/db/src/runner/secrets";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

// node:sqlite is the real SQLite D1 runs; Jest's resolver predates it, so load it directly.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...p: unknown[]): unknown; all(...p: unknown[]): unknown[]; get(...p: unknown[]): unknown };
  };
};

function apply(manifest: typeof photosControlManifest) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const m of manifest.migrations) db.exec(readFileSync(resolve(ROOT, m.path), "utf8"));
  return db;
}

describe("photos migration manifests", () => {
  it.each([
    ["control", photosControlManifest],
    ["index", photosIndexManifest],
  ])("%s: every checksum matches its file", (_name, m) => {
    for (const e of m.migrations) {
      expect(createHash("sha256").update(readFileSync(resolve(ROOT, e.path))).digest("hex")).toBe(e.checksum);
    }
  });

  it("control: ids are unique and the ledger comes first", () => {
    const ids = photosControlManifest.migrations.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("photos_control_000_tracking");
  });
});

describe("photos control shard schema (SQLite)", () => {
  const now = 1_797_900_000_000;

  function seeded() {
    const db = apply(photosControlManifest);
    db.prepare("INSERT INTO photos_tenant (id, org_id, project_id, shard_id, created_at) VALUES (?, ?, ?, ?, ?)").run("ten_A", "org_1", "prj_1", 0, now);
    return db;
  }

  it("creates every control table", () => {
    const db = apply(photosControlManifest);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "_migrations_applied",
        "photos_tenant",
        "photos_library",
        "photos_library_member",
        "storage_connection",
        "storage_pool",
        "storage_pool_member",
        "storage_policy",
        "storage_transfer",
      ]),
    );
  });

  it("applies twice without error (D1 has no transactions, so a rerun must be safe)", () => {
    const db = apply(photosControlManifest);
    for (const m of photosControlManifest.migrations) db.exec(readFileSync(resolve(ROOT, m.path), "utf8"));
  });

  it("allows one tenant per project", () => {
    const db = seeded();
    expect(() =>
      db.prepare("INSERT INTO photos_tenant (id, org_id, project_id, shard_id, created_at) VALUES (?, ?, ?, ?, ?)").run("ten_B", "org_1", "prj_1", 1, now),
    ).toThrow(/UNIQUE/);
  });

  it("refuses ids without their prefix", () => {
    const db = seeded();
    expect(() => db.prepare("INSERT INTO photos_library (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)").run("abc", "ten_A", "x", now)).toThrow(/CHECK/);
    expect(() => db.prepare("INSERT INTO photos_library (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)").run("libx", "ten_A", "x", now)).toThrow(/CHECK/);
  });

  it("refuses a library for a tenant that does not exist", () => {
    const db = seeded();
    expect(() => db.prepare("INSERT INTO photos_library (id, tenant_id, name, created_at) VALUES (?, ?, ?, ?)").run("lib_1", "ten_X", "x", now)).toThrow(/FOREIGN KEY/);
  });

  it("holds a connection with its role and defaults, and refuses unknown enums", () => {
    const db = seeded();
    const ins = "INSERT INTO storage_connection (id, tenant_id, provider, integration_ref, label, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
    db.prepare(ins).run("con_1", "ten_A", "google-drive", "int_1", "Drive", "backup", now, now);
    expect(db.prepare("SELECT mode, tier, breaker, state, priority FROM storage_connection WHERE id = 'con_1'").get()).toEqual({ mode: "rw", tier: "hot", breaker: "closed", state: "active", priority: 5 });
    expect(() => db.prepare(ins).run("con_2", "ten_A", "s3", "int_2", "R2", "mirror", now, now)).toThrow(/CHECK/);
  });

  it("refuses policy rules that are not JSON", () => {
    const db = seeded();
    expect(() => db.prepare("INSERT INTO storage_policy (id, tenant_id, name, rules, created_at) VALUES (?, ?, ?, ?, ?)").run("plc_1", "ten_A", "p", "{not json", now)).toThrow(/CHECK/);
  });
});

describe("photos shards from the wiring", () => {
  it("finds the control shard and index shards in order", () => {
    const raw = JSON.stringify({ d1_database_id: "p", photos_idx_01_id: "i1", photos_control_id: "c", photos_idx_00_id: "i0", photos_idx_00_name: "n" });
    expect(photosShardsFromWiring(raw)).toEqual([
      { key: "photos_control_id", kind: "control", databaseId: "c" },
      { key: "photos_idx_00_id", kind: "index", databaseId: "i0" },
      { key: "photos_idx_01_id", kind: "index", databaseId: "i1" },
    ]);
  });

  it("is empty without photos keys or wiring", () => {
    expect(photosShardsFromWiring(JSON.stringify({ d1_database_id: "p" }))).toEqual([]);
    expect(photosShardsFromWiring("")).toEqual([]);
  });
});
