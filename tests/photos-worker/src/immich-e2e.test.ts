import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { route as photos } from "@photos-worker/router";
import { route as gateway } from "@immich-gateway-worker/router";
import { route as hub } from "@storage-hub-worker/router";
import { Ledger, type LedgerStorage } from "@storage-hub-worker/ledger";
import { d1 } from "./d1-sqlite";
import { jpegWithExif } from "./exif.test";
import { expectImmich } from "./immich-schema";
import required from "../../../packages/contracts/immich/required-fields.json";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const ORG_UUID = "588df0a7-5520-4f96-a6bf-0da326e9daa0";
const USER = "usr_b955a0c7cd3c4539b6b80766c54d179f";

const membership = {
  fetch: async () => Response.json({ data: { memberships: [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId: ORG_UUID } }] } }),
} as unknown as Fetcher;

/** Two S3-compatible providers in memory, reached through global fetch. */
const buckets = new Map<string, Map<string, Uint8Array>>();
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const store = buckets.get(u.host);
    if (!store) return new Response("no such host", { status: 502 });
    const key = decodeURIComponent(u.pathname);
    if (init?.method === "PUT") {
      const b = new Uint8Array(init.body as Uint8Array);
      store.set(key, b);
      return new Response(null, { status: 200, headers: { etag: `"${b.length}-${b[b.length - 1]}"` } });
    }
    const b = store.get(key);
    if (init?.method === "DELETE") return store.delete(key), new Response(null, { status: 204 });
    if (!b) return new Response(null, { status: 404 });
    if (init?.method === "HEAD") return new Response(null, { headers: { etag: `"${b.length}-${b[b.length - 1]}"`, "content-length": String(b.length) } });
    return new Response(b);
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

const revoked: string[] = [];

/** integrations custody: store returns a ref per endpoint, mint returns keys. */
function custody() {
  const refs = new Map<string, Record<string, string>>();
  return {
    fetch: async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const p = new URL(url).pathname;
      if (p === "/v1/internal/storage-credentials") {
        const ref = `isc_${String(refs.size + 1).padStart(32, "0")}`;
        refs.set(ref, body.credentials);
        return Response.json({ data: { ref, facts: { endpoint: body.credentials.endpoint, bucket: body.credentials.bucket } } }, { status: 201 });
      }
      const mint = /storage-credentials\/(isc_\w+)\/mint$/.exec(p);
      if (mint) return Response.json({ data: { kind: "s3", provider: "s3-compatible", region: "auto", ...refs.get(mint[1]!) } });
      const rev = /storage-credentials\/(isc_\w+)\/revoke$/.exec(p);
      if (rev) return revoked.push(rev[1]!), Response.json({ data: { ref: rev[1] } });
      return new Response(null, { status: 404 });
    },
  } as unknown as Fetcher;
}

function ledgerNs(): DurableObjectNamespace {
  const stores = new Map<string, Map<string, unknown>>();
  return {
    idFromName: (n: string) => n,
    get: (n: string) => {
      if (!stores.has(n)) stores.set(n, new Map());
      const m = stores.get(n)!;
      const storage: LedgerStorage = {
        get: async <T>(k: string) => m.get(k) as T | undefined,
        put: async (k, v) => void m.set(k, v),
        delete: async (k) => m.delete(k),
        list: async <T>({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
      };
      return {
        fetch: async (_u: string, init?: RequestInit) => {
          const op = JSON.parse(String(init?.body));
          const l = new Ledger(storage);
          try {
            const data =
              op.op === "set" ? await l.setConnection(op.connectionId, op.capBytes, op.usedBytes).then(() => l.usage(op.connectionId))
              : op.op === "usage" ? await l.usage(op.connectionId)
              : op.op === "reserve" ? await l.reserve(op.connectionId, op.bytes)
              : op.op === "commit" ? await l.commit(op.reservationId, op.actualBytes)
              : op.op === "release" ? { released: await l.release(op.reservationId) }
              : { ok: true };
            return Response.json({ data });
          } catch (e) {
            return Response.json({ error: { code: (e as { code?: string }).code ?? "invalid", message: String(e) } }, { status: 409 });
          }
        },
      };
    },
  } as unknown as DurableObjectNamespace;
}

function world() {
  const shards = {
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
  };
  const pipelines: unknown[] = [];
  const hubEnv = { ENVIRONMENT: "t", ...shards, MEMBERSHIP_WORKER: membership, INTEGRATIONS_WORKER: custody(), POOL_LEDGER: ledgerNs() };
  const photosEnv = {
    ENVIRONMENT: "t",
    ...shards,
    MEMBERSHIP_WORKER: membership,
    ASSET_PIPELINE: { create: async (o: unknown) => void pipelines.push(o) } as unknown as Workflow,
    STORAGE_HUB_WORKER: { fetch: (u: string, init?: RequestInit) => hub(new Request(u, init), hubEnv) } as unknown as Fetcher,
  };
  const gwEnv = {
    ENVIRONMENT: "t", PUBLIC_GATEWAY_URL: "https://gw.test", CONSOLE_URL: "https://console.test", ...shards, MEMBERSHIP_WORKER: membership,
    PHOTOS_WORKER: { fetch: (u: string, init?: RequestInit) => photos(new Request(u, init), photosEnv as never) } as unknown as Fetcher,
  };
  const platform = (path: string, init: RequestInit = {}) =>
    gateway(new Request(`https://immich-gateway.internal/v1/organizations/${ORG}${path}`, { ...init, headers: { "x-actor-subject-id": USER, "x-actor-email": "me@example.com", "content-type": "application/json" } }), gwEnv as never);
  const app = (path: string, init: RequestInit = {}) => gateway(new Request(`https://gw.test/s/home/api${path}`, init), gwEnv as never);
  const call = (worker: "photos" | "hub", path: string, init: RequestInit = {}) => {
    const req = new Request(`https://x/v1/organizations/${ORG}${path}`, { ...init, headers: { "x-actor-subject-id": USER, ...(init.headers as Record<string, string>) } });
    return worker === "photos" ? photos(req, photosEnv as never) : hub(req, hubEnv as never);
  };
  return { call, pipelines, platform, app };
}

const json = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;
const s3 = (host: string) => ({ endpoint: `https://${host}`, bucket: "photos", accessKeyId: "AKIA0000", secretAccessKey: "secret-secret" });
function expectShape(dto: keyof typeof required, body: Record<string, unknown>) {
  const missing = (required[dto] as string[]).filter((k) => !(k in body));
  expect({ dto, missing }).toEqual({ dto, missing: [] });
}

async function signedInApp() {
  buckets.set("r2.test", new Map());
  buckets.set("b2.test", new Map());
  const w = world();
  await w.call("photos", "/photos/tenants", { method: "POST" });
  await w.call("hub", "/storage/connections", { method: "POST", body: JSON.stringify({ provider: "s3-compatible", label: "R2", credentials: s3("r2.test") }) });
  await w.call("hub", "/storage/connections", { method: "POST", body: JSON.stringify({ provider: "s3-compatible", label: "B2", role: "backup", credentials: s3("b2.test") }) });
  const server = (await json<{ data: { id: string } }>(await w.platform("/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) }))).data;
  const pw = (await json<{ data: { password: string } }>(await w.platform(`/immich-servers/${server.id}/app-passwords`, { method: "POST", body: "{}" }))).data.password;
  const login = await json(await w.app("/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", password: pw }) }));
  const auth = { authorization: `Bearer ${String(login.accessToken)}` };
  return { ...w, auth };
}

function form(photo: Uint8Array, fields: Record<string, string> = {}): FormData {
  const f = new FormData();
  f.set("deviceAssetId", "IMG_0001");
  f.set("deviceId", "pixel-9");
  f.set("fileCreatedAt", "2023-05-01T10:00:00.000Z");
  f.set("fileModifiedAt", "2023-05-01T10:00:00.000Z");
  f.set("isFavorite", "false");
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  f.set("assetData", new File([photo], "IMG_0001.jpg", { type: "image/jpeg" }));
  return f;
}

describe("the Immich app, end to end through the gateway", () => {
  it("backs a photo up with 2 of 2 copies, finds it again, and syncs it to the phone", async () => {
    const { app, auth } = await signedInApp();
    const photo = jpegWithExif({ make: "Google", dto: "2023:05:01 10:00:00" });

    const up = await app("/assets", { method: "POST", headers: auth, body: form(photo) });
    expect(up.status).toBe(201);
    const created = await json(up);
    expectShape("AssetMediaResponseDto", created);
    expect(created.status).toBe("created");
    expect(String(created.id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(buckets.get("r2.test")!.size + buckets.get("b2.test")!.size).toBe(2);

    const again = await app("/assets", { method: "POST", headers: auth, body: form(photo) });
    expect(again.status).toBe(200);
    expect(await json(again)).toEqual({ id: created.id, status: "duplicate" });

    const sha1 = new Uint8Array(await crypto.subtle.digest("SHA-1", photo));
    const check = await json<{ results: Record<string, unknown>[] }>(await app("/assets/bulk-upload-check", {
      method: "POST", headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ assets: [{ id: "a", checksum: btoa(String.fromCharCode(...sha1)) }, { id: "b", checksum: btoa("x".repeat(20)) }] }),
    }));
    expect(check.results).toEqual([
      { id: "a", action: "reject", reason: "duplicate", assetId: created.id, isTrashed: false },
      { id: "b", action: "accept" },
    ]);

    const asset = await json(await app(`/assets/${created.id}`, { headers: auth }));
    expectShape("AssetResponseDto", asset);
    expectImmich("AssetResponseDto", asset);
    expect(asset).toMatchObject({ id: created.id, type: "IMAGE", originalFileName: "IMG_0001.jpg", isFavorite: false });
    // No pipeline has run in this test, so the thumbnail falls back to the original's bytes.
    const thumb = await app(`/assets/${created.id}/thumbnail?size=thumbnail`, { headers: auth });
    expect(new Uint8Array(await thumb.arrayBuffer())).toEqual(photo);
    expect((await app(`/assets/00000000-0000-0000-0000-000000000000`, { headers: auth })).status).toBe(400);

    const buckets_ = await json<Record<string, unknown>[]>(await app("/timeline/buckets", { headers: auth }));
    expect(buckets_).toEqual([{ timeBucket: "2023-05-01", count: 1 }]);
    expectShape("TimeBucketsResponseDto", buckets_[0]!);
    const bucket = await json<Record<string, unknown[]>>(await app("/timeline/bucket?timeBucket=2023-05-01", { headers: auth }));
    expectShape("TimeBucketAssetResponseDto", bucket);
    expect(bucket.id).toEqual([created.id]);

    // Sync: the phone streams users and assets, acks, and the next stream is empty of assets.
    const stream = (body: unknown) => app("/sync/stream", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) });
    const s1 = await stream({ types: ["AuthUsersV2", "UsersV1", "AssetsV2", "AssetExifsV1", "AlbumsV3", "PeopleV1"] });
    expect(s1.headers.get("content-type")).toBe("application/jsonlines+json");
    const all = (await s1.text()).trim().split("\n").map((l) => JSON.parse(l) as { type: string; data: Record<string, unknown>; ack: string });
    const lines = all.filter((l) => l.type !== "SyncAckV1");
    expect(lines.map((l) => l.type)).toEqual(["AuthUserV2", "UserV1", "AssetV2", "AssetExifV1", "SyncCompleteV1"]);
    expectShape("SyncAuthUserV2", lines[0]!.data);
    expectShape("SyncUserV1", lines[1]!.data);
    expectShape("SyncAssetV2", lines[2]!.data);
    expectShape("SyncAssetExifV1", lines[3]!.data);
    expect(lines[2]!.data.id).toBe(created.id);
    expect(lines[3]!.data.make).toBeNull(); // the pipeline writes EXIF; none has run here

    const ack = await app("/sync/ack", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ acks: all.map((l) => l.ack) }) });
    expect(ack.status).toBe(204);
    const s2 = (await (await stream({ types: ["AuthUsersV2", "UsersV1", "AssetsV2", "AssetExifsV1"] })).text()).trim().split("\n").map((l) => JSON.parse(l).type);
    expect(s2).toEqual(["SyncCompleteV1"]);

    // reset: everything again.
    const s3_ = (await (await stream({ types: ["AssetsV2"], reset: true })).text()).trim().split("\n").map((l) => JSON.parse(l).type).filter((t) => t !== "SyncAckV1");
    expect(s3_).toEqual(["AssetV2", "SyncCompleteV1"]);
  });

  it("needs a session for everything but the probe", async () => {
    const { app } = await signedInApp();
    expect((await app("/assets", { method: "POST", body: form(new Uint8Array([1])) })).status).toBe(401);
    expect((await app("/sync/stream", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await app("/timeline/buckets")).status).toBe(401);
  });
});
