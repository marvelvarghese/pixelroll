import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { createTenant, indexScope, newId } from "@saas/photos-db";
import { AssetPipeline, commitStep, loadStep, metadataStep, stillsStep, type Loaded } from "@photos-worker/pipeline";
import type { Env } from "@photos-worker/env";
import { d1 } from "./d1-sqlite";
import { jpegWithExif } from "./exif.test";

const NOW = Date.UTC(2026, 11, 22, 10, 0, 0);

function images(): ImagesBinding {
  return {
    info: async () => ({ format: "image/jpeg", fileSize: 1000, width: 4032, height: 3024 }),
    input: () => ({
      transform: (t: { width: number }) => ({
        output: async () => ({ response: () => new Response(new Uint8Array(t.width)), contentType: () => "image/webp" }),
      }),
    }),
  } as unknown as ImagesBinding;
}

/** storage-hub's internal routes: read-first returns the original; puts are recorded. */
function hub(original: Uint8Array) {
  const puts: { url: string; size: number }[] = [];
  const fetcher = {
    fetch: async (url: string, init?: RequestInit) => {
      if (url.includes("objects:read-first")) {
        const { range } = JSON.parse(String(init!.body)) as { range?: { offset: number; length: number } };
        return new Response(range ? original.slice(range.offset, range.offset + range.length) : original.slice());
      }
      if (init?.method === "PUT") {
        const size = (init.body as Uint8Array).byteLength;
        puts.push({ url, size });
        const key = new URL(url).searchParams.get("key")!;
        return Response.json({ data: { path: key, providerChecksum: `etag-${size}`, checksumKind: "etag", sizeBytes: size } }, { status: 201 });
      }
      return new Response(null, { status: 404 });
    },
  } as unknown as Fetcher;
  return { fetcher, puts };
}

type P = { tenantId: string; assetId: string };
async function finish(env: Env, p: P, loaded: Loaded) {
  const meta = await metadataStep(env, p, loaded, "req");
  const stills = await stillsStep(env, p, loaded, meta, "req");
  return commitStep(env, p, loaded, meta, stills, null, NOW);
}

async function seed(mime = "image/jpeg") {
  const original = jpegWithExif({ make: "Google", model: "Pixel 9", dto: "2019:03:02 08:00:00", offset: "+00:00", gps: { lat: 10.5, lon: 76.25 } });
  const h = hub(original);
  const env = {
    ENVIRONMENT: "test",
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
    IMAGES: images(),
    STORAGE_HUB_WORKER: h.fetcher,
  } as unknown as Env;
  const ctx = await createTenant(env, { id: newId("ten", NOW), orgId: "org_a", projectId: "default", actorId: "usr_1", now: NOW });
  const s = indexScope(env, ctx);
  const assetId = newId("ast", NOW);
  await s.insert("photos_asset", {
    id: assetId, library_id: "lib_1", owner_id: "usr_1", checksum_sha1: "a".repeat(40), kind: "image", mime,
    size_bytes: original.byteLength, taken_at: NOW, created_at: NOW, updated_at: NOW,
  });
  await s.atomically([s.bucketDelta("lib_1", "2026-12", 1)]);
  for (const con of ["con_r2", "con_gd"]) {
    await s.insert("photos_replica", {
      id: newId("rep", NOW), asset_id: assetId, connection_id: con, path: `2026/12/${assetId}.jpg`, checksum_kind: "etag",
      size_bytes: original.byteLength, state: "ok", created_at: NOW,
    });
  }
  return { env, s, assetId, tenantId: ctx.tenantId, puts: h.puts };
}

describe("asset pipeline", () => {
  it("derives a thumbnail and a preview onto every connection with the original, and commits the metadata", async () => {
    const { env, s, assetId, tenantId, puts } = await seed();
    const p = { tenantId, assetId };
    const loaded = (await loadStep(env, p))!;
    expect(loaded.replicas).toHaveLength(2);
    const out = await finish(env, p, loaded);
    expect(puts.map((x) => new URL(x.url).searchParams.get("key"))).toEqual([
      `.photos/${assetId}/thumb.webp`, `.photos/${assetId}/thumb.webp`, `.photos/${assetId}/preview.webp`, `.photos/${assetId}/preview.webp`,
    ]);
    expect(out?.derivatives).toBe(2);

    const a = (await s.first<Record<string, unknown>>("photos_asset", { id: assetId }))!;
    expect(a.pipeline_state).toBe("done");
    expect(new Date(a.taken_at as number).toISOString()).toBe("2019-03-02T08:00:00.000Z");
    expect(a).toMatchObject({ width: 4032, height: 3024, geo_lat: 10.5, geo_lon: 76.25, tz: "+00:00" });
    expect(JSON.parse(a.exif as string)).toMatchObject({ make: "Google", model: "Pixel 9" });
    expect(await s.count("photos_derivative", { asset_id: assetId })).toBe(2);
    expect(await s.count("photos_replica", { derivative_id: { not: null } })).toBe(4);
    expect(await s.count("photos_change", { entity_id: assetId })).toBe(1);
    const buckets = await s.select<{ bucket: string; n: number }>("photos_bucket_count", {}, { orderBy: [["bucket", "asc"]] });
    expect(buckets).toEqual([expect.objectContaining({ bucket: "2019-03", n: 1 }), expect.objectContaining({ bucket: "2026-12", n: 0 })]);
  });

  it("skips an asset that is already done", async () => {
    const { env, s, assetId, tenantId } = await seed();
    await s.update("photos_asset", { id: assetId }, { pipeline_state: "done" });
    expect(await loadStep(env, { tenantId, assetId })).toBeNull();
  });

  it("finishes a video without a Media binding with an icon", async () => {
    const { env, s, assetId, tenantId, puts } = await seed("video/mp4");
    const p = { tenantId, assetId };
    await finish(env, p, (await loadStep(env, p))!);
    expect(puts).toHaveLength(0);
    expect((await s.first<{ pipeline_state: string }>("photos_asset", { id: assetId }))!.pipeline_state).toBe("done");
    expect(await s.first("photos_asset_media", { asset_id: assetId })).toMatchObject({ still: "icon", reason: "unavailable", playback: "original" });
  });

  it("runs load, metadata, stills, commit and ai as durable steps", async () => {
    const { env, assetId, tenantId } = await seed();
    const steps: string[] = [];
    const wf = new AssetPipeline({} as never, env as never);
    const out = await wf.run(
      { payload: { tenantId, assetId }, timestamp: new Date(), instanceId: "i1" } as never,
      { do: async (name: string, a: unknown, b?: unknown) => (steps.push(name), (typeof a === "function" ? a : b) as () => Promise<unknown>)() } as never,
    );
    expect(steps).toEqual(["load", "metadata", "stills", "commit", "ai"]);
    expect(out).toMatchObject({ assetId, derivatives: 2 });
  });
});
