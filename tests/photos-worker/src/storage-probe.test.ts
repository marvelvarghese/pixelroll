import type { ConnectionProbeReport, StorageConnection } from "@saas/contracts/photos";
import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { route as photos } from "@photos-worker/router";
import { route as hub } from "@storage-hub-worker/router";
import { fakeS3, xmlError } from "../../storage-adapters/src/fakes/s3";
import { d1 } from "./d1-sqlite";

// Probing a connection and who may change one (PXH-3), through the real
// routers on SQLite, with a fake S3 behind global fetch.

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const OTHER_ORG = "org_688df0a755204f96a6bf0da326e9daa0";
const uuid = (org: string) => org.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

/** usr_owner owns both orgs; usr_viewer views the first. */
const membership = {
  fetch: async (_u: string, init?: RequestInit) => {
    const { subject, orgId } = JSON.parse(String(init?.body)) as { subject: { id: string }; orgId: string };
    const role = subject.id === "usr_owner" ? "owner" : subject.id === "usr_viewer" && orgId === uuid(ORG) ? "viewer" : null;
    return Response.json({ data: { memberships: role ? [{ kind: "role_assignment", role, scope: { kind: "organization", orgId } }] : [] } });
  },
} as unknown as Fetcher;

const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" });
let broken: ((method: string) => Response | null) | null = null;
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (input: string, init?: RequestInit) => broken?.(init?.method ?? "GET") ?? s3.fetchFn(input, init)) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});
afterEach(() => {
  broken = null;
});

function custody() {
  const refs = new Map<string, Record<string, string>>();
  return {
    fetch: async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { orgId: string; credentials: Record<string, string> };
      const p = new URL(url).pathname;
      if (p === "/v1/internal/storage-credentials") {
        const ref = `isc_${String(refs.size + 1).padStart(32, "0")}`;
        refs.set(`${body.orgId}:${ref}`, body.credentials);
        return Response.json({ data: { ref, facts: { endpoint: body.credentials.endpoint, bucket: body.credentials.bucket } } }, { status: 201 });
      }
      const ref = /storage-credentials\/(isc_\w+)\//.exec(p)![1]!;
      const c = refs.get(`${body.orgId}:${ref}`);
      return c ? Response.json({ data: { kind: "s3", provider: "s3-compatible", region: "auto", ...c } }) : Response.json({ error: { code: "not_found", message: "No such credential" } }, { status: 404 });
    },
  } as unknown as Fetcher;
}

async function world() {
  const env = {
    ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership, INTEGRATIONS_WORKER: custody(),
    DB_CONTROL: d1(photosControlManifest), DB_IDX_00: d1(photosIndexManifest), DB_IDX_01: d1(photosIndexManifest), DB_IDX_02: d1(photosIndexManifest), DB_IDX_03: d1(photosIndexManifest),
  };
  const call = (path: string, method = "GET", body?: unknown, actor = "usr_owner", org = ORG) => {
    const req = new Request(`https://x/v1/organizations/${org}${path}`, { method, headers: { "x-actor-subject-id": actor }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return path.startsWith("/photos") ? photos(req, env as never) : hub(req, env as never);
  };
  await call("/photos/tenants", "POST");
  const made = await call("/storage/connections", "POST", {
    provider: "s3-compatible", label: "B2", capBytes: 1_000_000,
    credentials: { endpoint: "https://s3.us-west-004.backblazeb2.com", bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret" },
  });
  expect(made.status).toBe(201);
  const con = ((await made.json()) as { data: StorageConnection }).data;
  return { env, call, con };
}
const report = async (r: Response) => ((await r.json()) as { data: ConnectionProbeReport }).data;

describe("probing a connection", () => {
  it("checks credential, quota, speed and a write, and reports quota from the cap", async () => {
    const { env, call, con } = await world();
    const res = await call(`/storage/connections/${con.id}:probe`, "POST");
    expect(res.status).toBe(200);
    const r = await report(res);
    expect(r).toMatchObject({ ok: true, checksumKind: "etag", quota: { totalBytes: 1_000_000, source: "cap" }, connection: { quotaTotal: 1_000_000 } });
    expect(r.probes.map((p) => [p.kind, p.ok])).toEqual([["auth", true], ["quota", true], ["latency", true], ["write", true]]);
    expect(s3.objects.size).toBe(0);
    const rows = (await env.DB_CONTROL.prepare("SELECT kind, ok, error FROM storage_connection_probe ORDER BY id").all<{ kind: string }>()).results;
    expect(rows.map((x) => x.kind).sort()).toEqual(["auth", "latency", "quota", "write"]);
  });

  it("stops at a refused credential and says so without the provider's message", async () => {
    const { call, con } = await world();
    broken = () => xmlError(403, "InvalidAccessKeyId");
    const r = await report(await call(`/storage/connections/${con.id}:probe`, "POST"));
    expect(r.ok).toBe(false);
    expect(r.probes).toEqual([expect.objectContaining({ kind: "auth", ok: false, error: "auth: s3-compatible: list failed (403 InvalidAccessKeyId)" })]);
  });

  it("finds a bucket that lists but does not take writes", async () => {
    const { call, con } = await world();
    broken = (method) => (method === "PUT" ? xmlError(403, "AccessDenied") : null);
    const r = await report(await call(`/storage/connections/${con.id}:probe`, "POST"));
    expect(r.probes.filter((p) => !p.ok).map((p) => p.kind)).toEqual(["write"]);
  });

  it("does not write to a read-only connection", async () => {
    const { env, call, con } = await world();
    await env.DB_CONTROL.prepare("UPDATE storage_connection SET mode = 'ro' WHERE id = ?").bind(con.id).run();
    s3.requests.length = 0;
    const r = await report(await call(`/storage/connections/${con.id}:probe`, "POST"));
    expect(r.probes.map((p) => p.kind)).toEqual(["auth", "quota", "latency"]);
    expect(s3.requests.every((q) => q.method === "GET")).toBe(true);
  });
});

describe("who may change storage", () => {
  it("lets any member look, and only an owner or admin change", async () => {
    const { call, con } = await world();
    expect((await call("/storage/connections", "GET", undefined, "usr_viewer")).status).toBe(200);
    expect((await call(`/storage/connections/${con.id}`, "GET", undefined, "usr_viewer")).status).toBe(200);
    for (const [path, method] of [
      ["/storage/connections", "POST"],
      [`/storage/connections/${con.id}`, "PATCH"],
      [`/storage/connections/${con.id}`, "DELETE"],
      [`/storage/connections/${con.id}:probe`, "POST"],
      ["/storage/connections/google-drive:connect", "POST"],
    ] as const) {
      const res = await call(path, method, {}, "usr_viewer");
      expect([path, method, res.status]).toEqual([path, method, 403]);
    }
  });

  it("hides a workspace from a non-member, and one tenant's connection from another", async () => {
    const { call, con } = await world();
    expect((await call(`/storage/connections/${con.id}:probe`, "POST", undefined, "usr_stranger")).status).toBe(404);
    await call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    expect((await call(`/storage/connections/${con.id}:probe`, "POST", undefined, "usr_owner", OTHER_ORG)).status).toBe(404);
  });

  it("names a known service, not its host, as the failure domain", async () => {
    const { env } = await world();
    const row = await env.DB_CONTROL.prepare("SELECT failure_domain FROM storage_connection").first<{ failure_domain: string }>();
    expect(JSON.parse(row!.failure_domain)).toMatchObject({ provider: "s3:b2", location: "s3.us-west-004.backblazeb2.com" });
  });
});
