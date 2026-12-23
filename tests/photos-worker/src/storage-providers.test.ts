import { photosControlManifest } from "@saas/db/photos-manifest";
import { d1 } from "./d1-sqlite";
import { route as hubRoute } from "@storage-hub-worker/router";
import { adapterFrom, AVAILABLE_WAIT, CustodyError, mintCredential } from "@storage-hub-worker/custody";
import type { StorageProviderManifest } from "@saas/contracts/photos";
import { MANIFESTS, manifest } from "@storage-hub-worker/manifests";
import { DriveAdapter, S3Adapter, s3PresetForEndpoint } from "@saas/storage-adapters";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const ORG_UUID = "588df0a7-5520-4f96-a6bf-0da326e9daa0";

const membership = {
  fetch: async (_u: string, init?: RequestInit) => {
    const { orgId } = JSON.parse(String(init?.body)) as { orgId: string };
    return Response.json({ data: { memberships: orgId === ORG_UUID ? [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId } }] : [] } });
  },
} as unknown as Fetcher;

function integrations(answer: (path: string, body: unknown) => Response): Fetcher & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (u: string, init?: RequestInit) => {
      const path = new URL(u).pathname;
      calls.push(path);
      return answer(path, JSON.parse(String(init?.body)));
    },
  } as unknown as Fetcher & { calls: string[] };
}

const edge = (path: string, method = "GET", body?: unknown) =>
  new Request(`https://h${path}`, { method, headers: { "x-actor-subject-id": "usr_1", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

describe("storage provider manifests", () => {
  it("lists every provider to a member", async () => {
    const res = await hubRoute(edge(`/v1/organizations/${ORG}/storage/providers`), { ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership });
    const ids = ((await res.json()) as { data: { id: string }[] }).data.map((m) => m.id);
    expect(ids).toEqual(["s3-compatible", "google-drive", "dropbox", "onedrive", "box", "pcloud", "azure-blob", "webdav", "home-agent"]);
  });

  it("marks secret fields so the console never echoes them", () => {
    const s3 = manifest("s3-compatible")!;
    expect(s3.fields.filter((f) => f.secret).map((f) => f.key)).toEqual(["accessKeyId", "secretAccessKey"]);
    expect(manifest("google-drive")!.connect).toBe("oauth");
    expect(MANIFESTS.map((m) => m.capabilities.checksumKind)).toEqual(["etag", "md5", "content_hash", "quickxor", "sha1", "sha1", "md5", "etag", "sha256"]);
    expect(manifest("icloud")).toBeNull();
  });
});

describe("S3 presets", () => {
  const { presets } = manifest("s3-compatible")!;
  it("cover the services in the design", () => {
    expect(presets.map((p) => p.id)).toEqual(["r2", "aws", "b2", "wasabi", "storj", "idrive-e2", "hetzner", "scaleway", "gcs", "minio", "garage", "ceph", "other"]);
  });
  it("name the service of the endpoint they fill in", () => {
    for (const p of presets.filter((x) => x.endpoint)) {
      const endpoint = p.endpoint!.replace(/\{\w+\}/g, "eu-west-1");
      expect([p.id, s3PresetForEndpoint(endpoint)?.id]).toEqual([p.id, p.id]);
      expect(new URL(endpoint).protocol).toBe("https:");
      const used = [...`${p.endpoint}${p.region}`.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      expect(p.variables.map((v) => v.key).sort()).toEqual([...new Set(used)].sort());
    }
    expect(s3PresetForEndpoint("https://minio.example.com")).toBeNull();
    expect(s3PresetForEndpoint("https://backblazeb2.com.evil.example")).toBeNull();
    expect(s3PresetForEndpoint("not a url")).toBeNull();
  });
  it("keep how they match hosts to themselves", () => {
    expect(presets.every((p) => !("host" in p))).toBe(true);
  });
});

describe("custody client", () => {
  it("builds an S3 adapter from minted keys, under the connection's root", () => {
    const a = adapterFrom(
      { kind: "s3", provider: "s3-compatible", endpoint: "https://e", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s" },
      { label: "R2", rootPath: "photos" },
    );
    expect(a).toBeInstanceOf(S3Adapter);
    expect(a.label).toBe("R2");
  });

  it("builds a Drive adapter from a minted access token, and needs the folder", () => {
    const minted = { kind: "oauth" as const, provider: "google-drive" as const, accessToken: "ya29", expiresIn: 3600, facts: {} };
    expect(adapterFrom(minted, { label: "Drive", rootPath: "", folderId: "fld1234567890" })).toBeInstanceOf(DriveAdapter);
    expect(() => adapterFrom(minted, { label: "Drive", rootPath: "" })).toThrow(CustodyError);
  });

  it("surfaces custody's error code and status", async () => {
    const i = integrations(() => Response.json({ error: { code: "connection_tripped", message: "reconnect" } }, { status: 409 }));
    await expect(mintCredential(i, ORG, "isc_x", "r")).rejects.toMatchObject({ status: 409, code: "connection_tripped" });
  });
});

describe("Google Drive connect", () => {
  it("returns the consent URL from custody", async () => {
    const i = integrations(() => Response.json({ data: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } }));
    const res = await hubRoute(edge(`/v1/organizations/${ORG}/storage/connections/google-drive:connect`, "POST", { returnTo: "/storage/connections" }), {
      ENVIRONMENT: "t",
      MEMBERSHIP_WORKER: membership,
      INTEGRATIONS_WORKER: i,
      DB_CONTROL: d1(photosControlManifest),
    });
    expect(((await res.json()) as { data: { url: string } }).data.url).toMatch(/^https:\/\/accounts\.google\.com/);
    expect(i.calls).toEqual(["/v1/internal/storage-oauth/google-drive/start"]);
  });

  it("passes provider_not_configured through as 409", async () => {
    const i = integrations(() => Response.json({ error: { code: "provider_not_configured", message: "no" } }, { status: 409 }));
    const res = await hubRoute(edge(`/v1/organizations/${ORG}/storage/connections/google-drive:connect`, "POST", {}), {
      ENVIRONMENT: "t",
      MEMBERSHIP_WORKER: membership,
      INTEGRATIONS_WORKER: i,
      DB_CONTROL: d1(photosControlManifest),
    });
    expect(res.status).toBe(409);
  });
});

describe("internal object routes", () => {
  const TEN = "ten_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9";
  const CON = "con_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9";
  it("are only for photos-worker", async () => {
    const res = await hubRoute(
      new Request(`https://h/v1/internal/tenants/${TEN}/connections/${CON}/objects?key=a`, { method: "PUT", headers: { "x-actor-subject-id": "usr_1" } }),
      { ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership },
    );
    expect(res.status).toBe(404);
  });

  it("answer 404 for a tenant that does not exist", async () => {
    const db = { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as unknown as D1Database;
    const res = await hubRoute(
      new Request(`https://h/v1/internal/tenants/${TEN}/connections/${CON}/objects?path=x`, { headers: { "x-internal-actor": "photos-worker" } }),
      { ENVIRONMENT: "t", DB_CONTROL: db },
    );
    expect(res.status).toBe(404);
  });
});

describe("which providers can be signed in to here", () => {
  const both = ["app", "full"];
  const OAUTH = ["google-drive", "dropbox", "onedrive", "box", "pcloud"];
  const list = async (INTEGRATIONS_WORKER?: Fetcher) => {
    const res = await hubRoute(edge(`/v1/organizations/${ORG}/storage/providers`), { ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership, ...(INTEGRATIONS_WORKER ? { INTEGRATIONS_WORKER } : {}) });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: StorageProviderManifest[] }).data;
  };
  const answering = (can: unknown) => integrations(() => Response.json({ data: can }));
  const wait = AVAILABLE_WAIT.ms;
  afterEach(() => void (AVAILABLE_WAIT.ms = wait));

  it("says so for each that needs an app, and nothing for the others", async () => {
    const i = answering(Object.fromEntries(OAUTH.map((p) => [p, both])));
    const all = await list(i);
    expect(i.calls).toEqual(["/v1/internal/storage-oauth/available"]);
    expect(all.filter((m) => m.available === true).map((m) => m.id)).toEqual(OAUTH);
    expect(all.filter((m) => !OAUTH.includes(m.id)).every((m) => !("available" in m))).toBe(true);
    const off = await list(answering(Object.fromEntries(OAUTH.map((p) => [p, []]))));
    expect(off.filter((m) => m.available === false).map((m) => m.id)).toEqual(OAUTH);
  });

  it("says it for each access level", async () => {
    const dropbox = (await list(answering({ dropbox: ["app"] }))).find((m) => m.id === "dropbox")!;
    expect([dropbox.available, dropbox.access.map((a) => [a.id, a.available])]).toEqual([true, [["app", true], ["full", false]]]);
  });

  it("leaves it out when it cannot be found out, and the list is what it was", async () => {
    const before = JSON.parse(JSON.stringify(MANIFESTS)) as unknown;
    expect(await list()).toEqual(before);
    expect(await list(integrations(() => Response.json({ error: { code: "not_found" } }, { status: 404 })))).toEqual(before);
    expect(await list(integrations(() => new Response("oops", { status: 500 })))).toEqual(before);
    expect(await list({ fetch: () => Promise.reject(new Error("down")) } as unknown as Fetcher)).toEqual(before);
    expect(await list(answering({ dropbox: "yes" }))).toEqual(before);
    AVAILABLE_WAIT.ms = 20;
    expect(await list({ fetch: () => new Promise(() => undefined) } as unknown as Fetcher)).toEqual(before);
  });
});
