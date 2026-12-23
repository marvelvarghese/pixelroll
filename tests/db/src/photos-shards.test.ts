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

describe("photos index shard schema (SQLite)", () => {
  const now = 1_797_900_000_000;
  const sha1 = "a".repeat(40);
  const insAsset =
    "INSERT INTO photos_asset (id, tenant_id, library_id, owner_id, checksum_sha1, kind, mime, size_bytes, taken_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

  function seeded() {
    const db = apply(photosIndexManifest);
    db.prepare(insAsset).run("ast_1", "ten_A", "lib_1", "usr_1", sha1, "image", "image/jpeg", 100, now, now, now);
    return db;
  }

  it("creates every index table and drops the spike table", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE spike_asset (id TEXT)");
    for (const m of photosIndexManifest.migrations) db.exec(readFileSync(resolve(ROOT, m.path), "utf8"));
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "photos_asset",
        "photos_bucket_count",
        "photos_derivative",
        "photos_replica",
        "photos_album",
        "photos_album_asset",
        "photos_change",
        "photos_device_cursor",
        "storage_file_entry",
        "storage_file",
      ]),
    );
    expect(tables).not.toContain("spike_asset");
  });

  it("applies twice without error", () => {
    const db = apply(photosIndexManifest);
    for (const m of photosIndexManifest.migrations) db.exec(readFileSync(resolve(ROOT, m.path), "utf8"));
  });

  it("de-duplicates an asset by checksum within a library, not across libraries", () => {
    const db = seeded();
    expect(() => db.prepare(insAsset).run("ast_2", "ten_A", "lib_1", "usr_1", sha1, "image", "image/jpeg", 100, now, now, now)).toThrow(/UNIQUE/);
    db.prepare(insAsset).run("ast_3", "ten_A", "lib_2", "usr_1", sha1, "image", "image/jpeg", 100, now, now, now);
  });

  it("starts an asset under-replicated and its pipeline pending", () => {
    const db = seeded();
    expect(db.prepare("SELECT replica_state, pipeline_state, visibility FROM photos_asset WHERE id = 'ast_1'").get()).toEqual({
      replica_state: "under",
      pipeline_state: "pending",
      visibility: "timeline",
    });
  });

  it("serves the timeline from its index", () => {
    const db = seeded();
    const plan = db
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM photos_asset WHERE tenant_id = ? AND library_id = ? AND trashed_at IS NULL AND taken_at < ? ORDER BY taken_at DESC LIMIT 200")
      .all("ten_A", "lib_1", now) as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toMatch(/USING (COVERING )?INDEX photos_asset_timeline/);
  });

  it("holds a replica of an asset or of a derivative, never both or neither", () => {
    const db = seeded();
    const ins = "INSERT INTO photos_replica (id, tenant_id, asset_id, derivative_id, connection_id, path, checksum_kind, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
    db.prepare(ins).run("rep_1", "ten_A", "ast_1", null, "con_1", "a.jpg", "md5", 100, now);
    expect(() => db.prepare(ins).run("rep_2", "ten_A", null, null, "con_1", "a.jpg", "md5", 100, now)).toThrow(/CHECK/);
    db.prepare("INSERT INTO photos_derivative (id, tenant_id, asset_id, kind, created_at) VALUES (?, ?, ?, ?, ?)").run("drv_1", "ten_A", "ast_1", "thumb", now);
    expect(() => db.prepare(ins).run("rep_3", "ten_A", "ast_1", "drv_1", "con_1", "a.jpg", "md5", 100, now)).toThrow(/CHECK/);
  });

  it("orders the change feed by seq", () => {
    const db = seeded();
    const ins = "INSERT INTO photos_change (id, tenant_id, entity, entity_id, op, at) VALUES (?, ?, ?, ?, ?, ?)";
    db.prepare(ins).run("chg_b", "ten_A", "asset", "ast_1", "upsert", now);
    db.prepare(ins).run("chg_a", "ten_A", "asset", "ast_1", "delete", now);
    const rows = db.prepare("SELECT id, seq FROM photos_change WHERE tenant_id = ? ORDER BY seq").all("ten_A") as { id: string; seq: number }[];
    expect(rows.map((r) => r.id)).toEqual(["chg_b", "chg_a"]);
    expect(rows[1]!.seq).toBeGreaterThan(rows[0]!.seq);
  });

  it("checks bucket keys are year-month", () => {
    const db = seeded();
    db.prepare("INSERT INTO photos_bucket_count (tenant_id, library_id, bucket, n) VALUES (?, ?, ?, ?)").run("ten_A", "lib_1", "2026-12", 1);
    expect(() => db.prepare("INSERT INTO photos_bucket_count (tenant_id, library_id, bucket, n) VALUES (?, ?, ?, ?)").run("ten_A", "lib_1", "Dec 2026", 1)).toThrow(/CHECK/);
  });
});
