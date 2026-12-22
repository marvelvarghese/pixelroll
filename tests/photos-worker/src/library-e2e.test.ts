import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { route as photos } from "@photos-worker/router";
import { route as hub } from "@storage-hub-worker/router";
import { Ledger, type LedgerStorage } from "@storage-hub-worker/ledger";
import { d1 } from "./d1-sqlite";
import { jpegWithExif } from "./exif.test";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const ORG_UUID = "588df0a7-5520-4f96-a6bf-0da326e9daa0";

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
  const call = (worker: "photos" | "hub", path: string, init: RequestInit = {}) => {
    const req = new Request(`https://x/v1/organizations/${ORG}${path}`, { ...init, headers: { "x-actor-subject-id": "usr_1", ...(init.headers as Record<string, string>) } });
    return worker === "photos" ? photos(req, photosEnv as never) : hub(req, hubEnv as never);
  };
  return { call, pipelines };
}

const json = async <T>(r: Response) => ((await r.json()) as { data: T }).data;
const s3 = (host: string) => ({ endpoint: `https://${host}`, bucket: "photos", accessKeyId: "AKIA0000", secretAccessKey: "secret-secret" });

describe("first library, end to end", () => {
  it("sets up, connects two providers, uploads with 2 of 2 copies, and serves the timeline", async () => {
    buckets.set("r2.test", new Map());
    buckets.set("b2.test", new Map());
    const { call, pipelines } = world();

    const setup = await call("photos", "/photos/tenants", { method: "POST" });
    expect(setup.status).toBe(201);
    const { libraries } = await json<{ libraries: { id: string }[] }>(setup);
    expect((await call("photos", "/photos/tenants", { method: "POST" })).status).toBe(200);
    const lib = libraries[0]!.id;

    // Uploading before any connection is refused.
    const early = await call("photos", `/photos/libraries/${lib}/assets`, { method: "POST", body: new Uint8Array([1, 2, 3]), headers: { "content-type": "image/jpeg" } });
    expect(early.status).toBe(409);

    const primary = await call("hub", "/storage/connections", { method: "POST", body: JSON.stringify({ provider: "s3-compatible", label: "R2", credentials: s3("r2.test") }) });
    expect(primary.status).toBe(201);
    expect((await json<{ role: string }>(primary)).role).toBe("primary");
    expect(buckets.get("r2.test")!.size).toBe(0); // the check file was written and deleted
    const backup = await call("hub", "/storage/connections", { method: "POST", body: JSON.stringify({ provider: "s3-compatible", label: "B2", role: "backup", credentials: s3("b2.test") }) });
    expect((await json<{ role: string }>(backup)).role).toBe("backup");

    const photo = jpegWithExif({ make: "Google", dto: "2023:05:01 10:00:00" });
    const up = await call("photos", `/photos/libraries/${lib}/assets`, {
      method: "POST", body: photo, headers: { "content-type": "image/jpeg", "x-pixelroll-filename": "beach.jpg", "x-pixelroll-taken-at": "2023-05-01T10:00:00Z" },
    });
    expect(up.status).toBe(201);
    const { asset } = await json<{ asset: { id: string; copies: { verified: number; wanted: number }; replicaState: string } }>(up);
    expect(asset.copies).toEqual({ verified: 2, wanted: 2 });
    expect(asset.replicaState).toBe("ok");
    expect([...buckets.get("r2.test")!.keys()][0]).toMatch(new RegExp(`^/photos/pixelroll/2023/05/${asset.id}\\.jpg$`));
    expect(buckets.get("b2.test")!.size).toBe(1);
    expect(pipelines).toEqual([expect.objectContaining({ id: asset.id })]);

    const again = await call("photos", `/photos/libraries/${lib}/assets`, { method: "POST", body: photo, headers: { "content-type": "image/jpeg" } });
    expect(again.status).toBe(200);
    expect((await json<{ duplicate: boolean }>(again)).duplicate).toBe(true);

    expect(await json(await call("photos", `/photos/libraries/${lib}/buckets`))).toEqual([{ bucket: "2023-05", count: 1 }]);
    const page = await json<{ id: string; copies: unknown }[]>(await call("photos", `/photos/libraries/${lib}/buckets/2023-05`));
    expect(page.map((a) => a.id)).toEqual([asset.id]);

    const original = await call("photos", `/photos/assets/${asset.id}/original`);
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(photo);
    expect(original.headers.get("content-disposition")).toContain("beach.jpg");
    expect((await call("photos", `/photos/assets/${asset.id}/thumbnail`)).status).toBe(404); // the pipeline has not run

    const conns = await json<{ id: string }[]>(await call("hub", "/storage/connections"));
    expect(conns).toHaveLength(2);
    expect((await call("hub", `/storage/connections/${conns[1]!.id}`, { method: "DELETE" })).status).toBe(409);
    expect((await call("hub", `/storage/connections/${conns[0]!.id}`, { method: "PATCH", body: JSON.stringify({ role: "spare" }) })).status).toBe(409);
  });

  it("revokes the stored credential when the connection check fails", async () => {
    const { call } = world();
    await call("photos", "/photos/tenants", { method: "POST" });
    const res = await call("hub", "/storage/connections", { method: "POST", body: JSON.stringify({ provider: "s3-compatible", credentials: s3("unreachable.test") }) });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("connection_check_failed");
    expect(revoked).toEqual(["isc_00000000000000000000000000000001"]);
  });

  it("refuses an unsupported type and an empty body", async () => {
    const { call } = world();
    const { libraries } = await json<{ libraries: { id: string }[] }>(await call("photos", "/photos/tenants", { method: "POST" }));
    const lib = libraries[0]!.id;
    expect((await call("photos", `/photos/libraries/${lib}/assets`, { method: "POST", body: "x", headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await call("photos", `/photos/libraries/${lib}/assets`, { method: "POST", body: new Uint8Array(), headers: { "content-type": "image/jpeg" } })).status).toBe(400);
  });
});
