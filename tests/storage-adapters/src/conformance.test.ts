import { AdapterError, DriveAdapter, S3Adapter, type AdapterErrorCode } from "@saas/storage-adapters";
import { conformanceChecks, runConformance } from "@saas/storage-adapters/conformance";
import { driveError, fakeDrive } from "./fakes/drive";
import { fakeS3, xmlError } from "./fakes/s3";

const s3Cfg = { endpoint: "https://s3.test", bucket: "photos", region: "auto", accessKeyId: "AKIAGOOD", secretAccessKey: "secret", rootPath: "pixelroll" };

describe("S3-compatible (fake)", () => {
  const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" });
  const a = new S3Adapter(s3Cfg, s3.fetchFn);
  const denied = new S3Adapter({ ...s3Cfg, accessKeyId: "AKIABAD" }, s3.fetchFn);
  it.each(conformanceChecks(a, { denied, fetchFn: s3.fetchFn }).map((c) => [c.name, c] as const))("%s", (_n, c) => c.run());
  it("left nothing behind", () => expect([[...s3.objects.keys()], [...s3.uploads.keys()]]).toEqual([[], []]));

  it("lists only what is under the connection's root", async () => {
    s3.objects.set("elsewhere/x.jpg", { body: new Uint8Array(1), etag: "e", meta: {}, at: 0 });
    s3.objects.set("pixelroll-other/x.jpg", { body: new Uint8Array(1), etag: "e", meta: {}, at: 0 });
    s3.objects.set("pixelroll/in.jpg", { body: new Uint8Array(1), etag: "e", meta: {}, at: 0 });
    s3.objects.set("pixelroll/folder/", { body: new Uint8Array(0), etag: "e", meta: {}, at: 0 });
    expect((await a.list()).entries.map((e) => e.name)).toEqual(["in.jpg"]);
  });
});

describe("Google Drive (fake)", () => {
  const d = fakeDrive({ token: "ya29.good", limit: 100 * 1024 * 1024 });
  const a = new DriveAdapter({ accessToken: "ya29.good", folderId: "folder00000001" }, d.fetchFn);
  const denied = new DriveAdapter({ accessToken: "ya29.bad", folderId: "folder00000001" }, d.fetchFn);
  it.each(conformanceChecks(a, { denied, fetchFn: d.fetchFn }).map((c) => [c.name, c] as const))("%s", (_n, c) => c.run());
  // A folder made for a moved file stays, and is used again.
  it("left no file behind", () => expect([[...d.files.values()].map((f) => f.mimeType), d.sessions.size]).toEqual([["application/vnd.google-apps.folder"], 0]));

  it("keeps a key longer than one Drive property holds", async () => {
    const key = `${"é".repeat(200)}/${"b".repeat(200)}.jpg`;
    const s = await a.put(key, new Uint8Array([1]), "image/jpeg");
    expect((await a.list()).entries.map((e) => e.name)).toEqual([key]);
    await a.delete(s.path);
  });
});

describe("the suite itself", () => {
  it("reports what is wrong with an adapter instead of throwing", async () => {
    const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" });
    const a = new S3Adapter(s3Cfg, s3.fetchFn);
    a.get = async () => new Response("wrong bytes");
    const r = await runConformance(a);
    expect(r.failed).toBeGreaterThan(0);
    expect(r.checks.find((c) => c.name.startsWith("put, head and get"))).toMatchObject({ ok: false, detail: "get returned other bytes" });
    expect(r.passed + r.failed).toBe(r.checks.length);
  });
});

describe("error codes", () => {
  const codeOf = async (p: Promise<unknown>): Promise<AdapterErrorCode | null> => p.then(() => null, (e: unknown) => (e instanceof AdapterError ? e.code : null));
  it.each([
    [() => xmlError(403, "InvalidAccessKeyId"), "auth"],
    [() => xmlError(403, "AccessDenied"), "scope"],
    [() => xmlError(503, "SlowDown"), "throttled"],
    [() => xmlError(500, "InternalError"), "unavailable"],
  ] as const)("S3 %#", async (res, code) => {
    expect(await codeOf(new S3Adapter(s3Cfg, async () => res()).list())).toBe(code);
  });
  it.each([
    [() => driveError(403, "userRateLimitExceeded"), "throttled"],
    [() => driveError(429, "rateLimitExceeded"), "throttled"],
    [() => driveError(403, "storageQuotaExceeded"), "quota"],
    [() => driveError(403, "insufficientFilePermissions"), "scope"],
    [() => driveError(401, "authError"), "auth"],
  ] as const)("Drive %#", async (res, code) => {
    expect(await codeOf(new DriveAdapter({ accessToken: "t", folderId: "f" }, async () => res()).list())).toBe(code);
  });
  it("keeps Retry-After", async () => {
    const err = (await new S3Adapter(s3Cfg, async () => xmlError(503, "SlowDown", { "retry-after": "7" })).list().catch((e: unknown) => e)) as AdapterError;
    expect(err.retryAfterMs).toBe(7000);
  });
});
