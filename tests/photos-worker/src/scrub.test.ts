import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { controlScope, createTenant, indexScope, newId } from "@saas/photos-db";
import { scrubTenant } from "@photos-worker/scrub";
import { scheduledScrub, CRON_FULL, CRON_SAMPLE } from "@photos-worker/scrub-workflow";
import type { Env } from "@photos-worker/env";
import { d1 } from "./d1-sqlite";

const NOW = Date.UTC(2026, 11, 22);

async function sha(b: Uint8Array) {
  const d = await crypto.subtle.digest("SHA-256", b);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Two "providers" in memory, reached through storage-hub's internal routes. */
function storage() {
  const objects = new Map<string, Uint8Array>(); // `${con}|${path}`
  const etag = (b: Uint8Array) => `etag-${b.length}-${b.reduce((a, x) => (a * 31 + x) >>> 0, 7)}`;
  const fetcher = {
    fetch: async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const con = /connections\/([^/]+)\/objects/.exec(u.pathname)?.[1];
      if (u.pathname.endsWith("objects:read-first")) {
        const { replicas } = JSON.parse(String(init?.body)) as { replicas: { connectionId: string; path: string }[] };
        for (const r of replicas) {
          const b = objects.get(`${r.connectionId}|${r.path}`);
          if (b) return new Response(b);
        }
        return Response.json({ error: { code: "not_found" } }, { status: 404 });
      }
      if (init?.method === "PUT") {
        const key = u.searchParams.get("key")!;
        const b = new Uint8Array(init.body as Uint8Array);
        objects.set(`${con}|${key}`, b);
        return Response.json({ data: { path: key, providerChecksum: etag(b), checksumKind: "etag", sizeBytes: b.length } }, { status: 201 });
      }
      const path = u.searchParams.get("path")!;
      const b = objects.get(`${con}|${path}`);
      if (!b) return Response.json({ error: { code: "not_found" } }, { status: 404 });
      return Response.json({ data: { path, providerChecksum: etag(b), checksumKind: "etag", sizeBytes: b.length } });
    },
  } as unknown as Fetcher;
  return { objects, etag, fetcher };
}

async function seed() {
  const st = storage();
  const env = {
    ENVIRONMENT: "test",
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
    STORAGE_HUB_WORKER: st.fetcher,
  } as unknown as Env;
  const ctx = await createTenant(env, { id: newId("ten", NOW), orgId: "org_a", projectId: "default", actorId: "u", now: NOW });
  const s = indexScope(env, ctx);
  const assetId = newId("ast", NOW);
  const bytes = new TextEncoder().encode("the original photo bytes");
  await s.insert("photos_asset", {
    id: assetId, library_id: "lib_1", owner_id: "u", checksum_sha1: "b".repeat(40), kind: "image", mime: "image/jpeg",
    size_bytes: bytes.length, taken_at: NOW, replica_state: "ok", created_at: NOW, updated_at: NOW,
  });
  const path = `2026/12/${assetId}.jpg`;
  for (const con of ["con_r2", "con_gd"]) {
    st.objects.set(`${con}|${path}`, bytes);
    await s.insert("photos_replica", {
      id: newId("rep", NOW), asset_id: assetId, connection_id: con, path, provider_checksum: st.etag(bytes), checksum_kind: "etag",
      sha256: await sha(bytes), size_bytes: bytes.length, state: "ok", created_at: NOW,
    });
  }
  return { env, ctx, s, st, assetId, path, bytes };
}

const stateOf = async (s: ReturnType<typeof indexScope>, assetId: string) =>
  (await s.first<{ replica_state: string }>("photos_asset", { id: assetId }))!.replica_state;

describe("scrub", () => {
  it("verifies two healthy copies and records the run", async () => {
    const { env, ctx, s, assetId } = await seed();
    const sum = await scrubTenant(env, ctx.tenantId, "full", NOW);
    expect(sum).toMatchObject({ checked: 2, ok: 2, missing: 0, mismatch: 0, repaired: 0 });
    expect(await stateOf(s, assetId)).toBe("ok");
    expect(await controlScope(env, ctx).count("storage_scrub_run", { kind: "full" })).toBe(1);
  });

  it("finds a copy deleted by hand, and repairs it from the healthy one", async () => {
    const { env, ctx, s, st, assetId, path, bytes } = await seed();
    st.objects.delete(`con_gd|${path}`);
    const sum = await scrubTenant(env, ctx.tenantId, "full", NOW);
    expect(sum).toMatchObject({ missing: 1, repaired: 1 });
    expect(st.objects.get(`con_gd|${path}`)).toEqual(bytes);
    expect(await stateOf(s, assetId)).toBe("ok");
    expect(await s.count("photos_change", { entity: "replica" })).toBe(1);
  });

  it("finds a corrupted copy by its checksum, and repairs it", async () => {
    const { env, ctx, st, path, bytes } = await seed();
    st.objects.set(`con_r2|${path}`, new TextEncoder().encode("garbage garbage garbage!"));
    const sum = await scrubTenant(env, ctx.tenantId, "full", NOW);
    expect(sum).toMatchObject({ mismatch: 1, repaired: 1 });
    expect(st.objects.get(`con_r2|${path}`)).toEqual(bytes);
  });

  it("marks the asset last_copy, then lost, when nothing healthy remains", async () => {
    const { env, ctx, s, st, assetId, path } = await seed();
    st.objects.delete(`con_gd|${path}`);
    st.objects.delete(`con_r2|${path}`);
    await scrubTenant(env, ctx.tenantId, "full", NOW);
    expect(await stateOf(s, assetId)).toBe("lost");
    expect(await s.count("photos_replica", { state: "missing" })).toBe(2);
  });

  it("samples about 0.5% in a daily pass, reading the bytes", async () => {
    const { env, ctx } = await seed();
    expect((await scrubTenant(env, ctx.tenantId, "sample", NOW, () => 0.9)).checked).toBe(0);
    expect((await scrubTenant(env, ctx.tenantId, "sample", NOW, () => 0.001)).checked).toBe(2);
  });

  it("the cron starts one instance per tenant, full on Sundays and a sample daily", async () => {
    const { env, ctx } = await seed();
    const created: unknown[] = [];
    const e = { ...env, SCRUB: { create: async (o: unknown) => void created.push(o) } } as unknown as Env;
    expect(await scheduledScrub(e, CRON_FULL)).toBe(1);
    expect(await scheduledScrub(e, CRON_SAMPLE)).toBe(1);
    expect(created).toEqual([
      expect.objectContaining({ params: { tenantId: ctx.tenantId, kind: "full" } }),
      expect.objectContaining({ params: { tenantId: ctx.tenantId, kind: "sample" } }),
    ]);
  });
});
