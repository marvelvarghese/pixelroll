import type { ConnectionProbeReport, StorageConnection } from "@saas/contracts/photos";
import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { route as photos } from "@photos-worker/router";
import { route as hub } from "@storage-hub-worker/router";
import { fakeDrive } from "../../storage-adapters/src/fakes/drive";
import { fakeDropbox } from "../../storage-adapters/src/fakes/dropbox";
import { fakeBox } from "../../storage-adapters/src/fakes/box";
import { fakePCloud } from "../../storage-adapters/src/fakes/pcloud";
import { fakeOneDrive } from "../../storage-adapters/src/fakes/onedrive";
import { fakeWebDav } from "../../storage-adapters/src/fakes/webdav";
import { d1 } from "./d1-sqlite";

// Connecting an OAuth provider through the real routers (PXH-4): the grant the
// callback handed to the console becomes a connection, once.

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const UUID = "588df0a7-5520-4f96-a6bf-0da326e9daa0";
const REF = `isc_${"1".repeat(32)}`;
const membership = { fetch: async () => Response.json({ data: { memberships: [{ kind: "role_assignment", role: "admin", scope: { kind: "organization", orgId: UUID } }] } }) } as unknown as Fetcher;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function world(opts: { limit?: number; provider?: string; access?: string } = {}) {
  const dropbox = fakeDropbox({ token: "ya29" });
  const pcloud = fakePCloud({ tokens: ["ya29"], host: "eapi.pcloud.com" });
  const box = fakeBox({ token: "ya29", total: 10_000_000_000 });
  const onedrive = fakeOneDrive({ token: "ya29", access: opts.access === "full" ? "full" : "app" });
  const drive = fakeDrive({ token: "ya29", limit: opts.limit ?? 15_000_000_000 });
  // Folder creation goes to files.create without an upload.
  globalThis.fetch = (async (u: string, i?: RequestInit) => {
    if (/microsoft\.com$|1drv\.test$/.test(new URL(u).host)) return onedrive.fetchFn(u, i);
    if (/\.box\.com$|boxcloud\.com$/.test(new URL(u).host)) return box.fetchFn(u, i);
    if (new URL(u).host.endsWith("pcloud.com")) return pcloud.fetchFn(u, i);
    if (new URL(u).host.endsWith("dropboxapi.com")) return dropbox.fetchFn(u, i);
    if (i?.method === "POST" && new URL(u).pathname === "/drive/v3/files") {
      const meta = JSON.parse(String(i.body)) as { name: string; mimeType: string };
      return Response.json({ id: drive.add(meta).id });
    }
    return drive.fetchFn(u, i);
  }) as typeof fetch;
  const revoked: string[] = [];
  const started: { path: string; body: Record<string, unknown> }[] = [];
  const custody = {
    fetch: async (u: string, i?: RequestInit) => {
      const path = new URL(u).pathname;
      if (path.endsWith("/start")) return started.push({ path, body: JSON.parse(String(i?.body)) }), Response.json({ data: { url: "https://accounts.google.com/x" } });
      if (path.endsWith("/revoke")) return revoked.push(path.split("/")[4]!), Response.json({ data: {} });
      return Response.json({ data: { kind: "oauth", provider: opts.provider ?? "google-drive", accessToken: "ya29", expiresIn: 3600, facts: { accountEmail: "me@example.com", access: opts.access ?? "app", ...(opts.provider === "pcloud" ? { apiHost: "eapi.pcloud.com" } : {}) } } });
    },
  } as unknown as Fetcher;
  const env = { ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership, INTEGRATIONS_WORKER: custody, DB_CONTROL: d1(photosControlManifest), DB_IDX_00: d1(photosIndexManifest), DB_IDX_01: d1(photosIndexManifest), DB_IDX_02: d1(photosIndexManifest), DB_IDX_03: d1(photosIndexManifest) };
  const call = (path: string, method = "GET", body?: unknown, integrations: Fetcher = custody) => {
    const req = new Request(`https://x/v1/organizations/${ORG}${path}`, { method, headers: { "x-actor-subject-id": "usr_1" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return path.startsWith("/photos") ? photos(req, env as never) : hub(req, { ...env, INTEGRATIONS_WORKER: integrations } as never);
  };
  await call("/photos/tenants", "POST");
  return { call, drive, dropbox, onedrive, box, pcloud, revoked, started };
}
const body = async <T>(r: Response) => (await r.json()) as { data: T; error: { code: string } };

it("connects a Drive account and reads its real quota", async () => {
  const { call, drive } = await world();
  const res = await call("/storage/connections", "POST", { provider: "google-drive", integrationRef: REF });
  expect(res.status).toBe(201);
  const con = (await body<StorageConnection>(res)).data;
  expect(con).toMatchObject({ label: "Google Drive", account: "me@example.com", access: "app", rootPath: "" });
  drive.files.get([...drive.files.keys()][0]!)!.body = new Uint8Array(1234);
  const r = (await body<ConnectionProbeReport>(await call(`/storage/connections/${con.id}:probe`, "POST"))).data;
  expect(r).toMatchObject({ ok: true, checksumKind: "md5", quota: { usedBytes: 1234, totalBytes: 15_000_000_000, source: "provider" }, connection: { quotaUsed: 1234, quotaTotal: 15_000_000_000 } });
});

it("uses a sign-in for one connection, and a second try does not break the first", async () => {
  const { call, revoked } = await world();
  await call("/storage/connections", "POST", { provider: "google-drive", integrationRef: REF });
  const again = await call("/storage/connections", "POST", { provider: "google-drive", integrationRef: REF });
  expect([again.status, (await body(again)).error.code]).toEqual([409, "credential_in_use"]);
  expect(revoked).toEqual([]);
});

it("revokes the sign-in when the Drive takes no file", async () => {
  const { call, revoked } = await world({ limit: 1 });
  expect((await call("/storage/connections", "POST", { provider: "google-drive", integrationRef: REF })).status).toBe(422);
  expect(revoked).toEqual([REF]);
});

it("asks only for access levels the provider has, and only providers that sign in", async () => {
  const { call, started } = await world();
  expect((await call("/storage/connections/google-drive:connect", "POST", { returnTo: "/orgs/home/storage", access: "full" })).status).toBe(200);
  expect(started).toEqual([{ path: "/v1/internal/storage-oauth/google-drive/start", body: { orgId: ORG, actorId: "usr_1", returnTo: "/orgs/home/storage", access: "full" } }]);
  for (const [p, b] of [["google-drive", { access: "everything" }], ["s3-compatible", {}], ["constructor", {}]] as const) {
    expect((await call(`/storage/connections/${p}:connect`, "POST", b)).status).toBe(400);
  }
});

it.each([
  ["app", ""],
  ["full", "PixelRoll"],
])("connects Dropbox with %s access and reads its quota", async (access, rootPath) => {
  const { call, dropbox } = await world({ provider: "dropbox", access });
  const res = await call("/storage/connections", "POST", { provider: "dropbox", integrationRef: REF });
  expect(res.status).toBe(201);
  const con = (await body<StorageConnection>(res)).data;
  expect(con).toMatchObject({ provider: "dropbox", label: "Dropbox", account: "me@example.com", access, rootPath });
  const r = (await body<ConnectionProbeReport>(await call(`/storage/connections/${con.id}:probe`, "POST"))).data;
  expect(r).toMatchObject({ ok: true, checksumKind: "content_hash", quota: { usedBytes: 0, totalBytes: 2_000_000_000, source: "provider" } });
  expect(dropbox.files.size).toBe(0);
});

it("does not take one provider's sign-in for another", async () => {
  const { call } = await world({ provider: "dropbox" });
  expect((await call("/storage/connections", "POST", { provider: "google-drive", integrationRef: REF })).status).toBe(400);
});

it.each(["app", "full"])("connects OneDrive with %s access and reads its quota", async (access) => {
  const { call, onedrive } = await world({ provider: "onedrive", access });
  const res = await call("/storage/connections", "POST", { provider: "onedrive", integrationRef: REF });
  expect(res.status).toBe(201);
  const con = (await body<StorageConnection>(res)).data;
  expect(con).toMatchObject({ provider: "onedrive", label: "OneDrive", access, rootPath: "" });
  const r = (await body<ConnectionProbeReport>(await call(`/storage/connections/${con.id}:probe`, "POST"))).data;
  expect(r).toMatchObject({ ok: true, checksumKind: "quickxor", quota: { usedBytes: 0, totalBytes: 5_000_000_000, source: "provider" } });
  expect(onedrive.files()).toEqual([]);
});

it.each(["app", "full"])("connects Box with %s access, in a folder it finds again the next time", async (access) => {
  const { call, box } = await world({ provider: "box", access });
  const res = await call("/storage/connections", "POST", { provider: "box", integrationRef: REF });
  expect(res.status).toBe(201);
  const con = (await body<StorageConnection>(res)).data;
  // The folder's id is nobody's to see.
  expect(con).toMatchObject({ provider: "box", label: "Box", account: "me@example.com", access, rootPath: "" });
  const r = (await body<ConnectionProbeReport>(await call(`/storage/connections/${con.id}:probe`, "POST"))).data;
  expect(r).toMatchObject({ ok: true, checksumKind: "sha1", quota: { usedBytes: 0, totalBytes: 10_000_000_000, source: "provider" } });
  expect(box.files()).toEqual([]);
  await call(`/storage/connections/${con.id}`, "DELETE");
  expect((await call("/storage/connections", "POST", { provider: "box", integrationRef: REF })).status).toBe(201);
  expect([...box.items.values()].filter((i) => i.name === "PixelRoll")).toHaveLength(1);
});

it.each(["app", "full"])("connects pCloud with %s access, on the server its account is on", async (access) => {
  const { call, pcloud } = await world({ provider: "pcloud", access });
  const res = await call("/storage/connections", "POST", { provider: "pcloud", integrationRef: REF });
  expect(res.status).toBe(201);
  const con = (await body<StorageConnection>(res)).data;
  expect(con).toMatchObject({ provider: "pcloud", label: "pCloud", account: "me@example.com", access, rootPath: "", failureDomain: { provider: "pcloud", location: "Europe" } });
  const r = (await body<ConnectionProbeReport>(await call(`/storage/connections/${con.id}:probe`, "POST"))).data;
  expect(r).toMatchObject({ ok: true, checksumKind: "sha1", quota: { usedBytes: 0, totalBytes: 10_000_000_000, source: "provider" } });
  expect(pcloud.files("ya29")).toEqual([]);
});

it("connects a WebDAV server with a typed password, in a pixelroll folder", async () => {
  const { call, revoked } = await world();
  const dav = fakeWebDav({ user: "me", pass: "app-pass", base: "/remote.php/dav/files/me" });
  globalThis.fetch = dav.fetchFn as typeof fetch;
  const secret = { url: "https://cloud.example.com/remote.php/dav/files/me", username: "me", password: "app-pass" };
  const env = { calls: [] as Record<string, unknown>[] };
  // The custody of this world only knows grants; this one takes a password.
  const keys = {
    fetch: async (u: string, i?: RequestInit) => {
      const path = new URL(u).pathname;
      const b = JSON.parse(String(i?.body)) as Record<string, unknown>;
      env.calls.push({ path, ...b });
      return path.endsWith("/storage-credentials")
        ? Response.json({ data: { ref: REF, facts: { url: secret.url, username: "me" } } }, { status: 201 })
        : Response.json({ data: { kind: "basic", provider: "webdav", facts: {}, ...secret } });
    },
  } as unknown as Fetcher;
  const res = await call("/storage/connections", "POST", { provider: "webdav", label: "Home cloud", credentials: secret }, keys);
  expect(res.status).toBe(201);
  const con = (await body<StorageConnection>(res)).data;
  expect(con).toMatchObject({ provider: "webdav", label: "Home cloud", account: "me@cloud.example.com", access: null, rootPath: "pixelroll" });
  expect(JSON.stringify(con)).not.toContain("app-pass");
  expect(env.calls[0]).toMatchObject({ path: "/v1/internal/storage-credentials", provider: "webdav" });
  const r = (await body<ConnectionProbeReport>(await call(`/storage/connections/${con.id}:probe`, "POST", undefined, keys))).data;
  expect(r).toMatchObject({ ok: true, checksumKind: "etag", quota: { usedBytes: 100, totalBytes: 1000, source: "provider" } });
  expect([dav.files.size, revoked.length]).toEqual([0, 0]);
});
