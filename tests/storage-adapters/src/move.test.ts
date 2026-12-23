import { AzureBlobAdapter, DriveAdapter, S3Adapter, type FetchFn } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeDrive } from "./fakes/drive";
import { fakeS3 } from "./fakes/s3";

// Moving a file on a provider that only copies: the old one goes last, and only
// when the new one was seen to be there and whole.

const s3 = (around?: (f: FetchFn) => FetchFn) => {
  const f = fakeS3({ bucket: "photos", accessKeyId: "AK" });
  return { f, a: new S3Adapter({ endpoint: "https://s3.test", region: "auto", bucket: "photos", accessKeyId: "AK", secretAccessKey: "secret", rootPath: "pix" }, around ? around(f.fetchFn) : f.fetchFn) };
};
const copying = (init?: RequestInit) => new Headers(init?.headers).has("x-amz-copy-source");

it("S3: keeps what it knew about the file, and leaves the old one until the copy is there", async () => {
  const { f, a } = s3();
  const s = await a.put("2026/a b.jpg", sampleBytes(50, 1), "image/jpeg");
  const m = await a.move(s.path, ".photos/trash/a b.jpg");
  expect(m).toMatchObject({ path: "pix/.photos/trash/a b.jpg", sizeBytes: 50, sha256: s.sha256 });
  expect([...f.objects.keys()]).toEqual(["pix/.photos/trash/a b.jpg"]);
});

it.each([
  ["answers 200 with an error in it", () => new Response("<Error><Code>InternalError</Code></Error>"), "unavailable"],
  ["says it is done when it is not", () => new Response("<CopyObjectResult><ETag>&quot;x&quot;</ETag></CopyObjectResult>"), "unavailable"],
  ["is too busy", () => new Response("<Error><Code>SlowDown</Code></Error>", { status: 503 }), "throttled"],
] as const)("S3: a provider that %s loses nothing", async (_what, answer, code) => {
  const { f, a } = s3((real) => async (u, i) => (copying(i) ? answer() : real(u, i)));
  const s = await a.put("a.jpg", sampleBytes(50, 1), "image/jpeg");
  await expect(a.move(s.path, "t/a.jpg")).rejects.toMatchObject({ code });
  expect([...f.objects.keys()]).toEqual(["pix/a.jpg"]);
});

it("S3: stopped after the copy, it is done again", async () => {
  let stop = true;
  const { f, a } = s3((real) => async (u, i) => {
    if (stop && i?.method === "DELETE") throw new TypeError("gone");
    return real(u, i);
  });
  const s = await a.put("a.jpg", sampleBytes(50, 1), "image/jpeg");
  await expect(a.move(s.path, "t/a.jpg")).rejects.toThrow("gone");
  expect(f.objects.size).toBe(2);
  stop = false;
  expect((await a.move(s.path, "t/a.jpg"))?.path).toBe("pix/t/a.jpg");
  expect([...f.objects.keys()]).toEqual(["pix/t/a.jpg"]);
});

it("S3: what CopyObject does not take is refused, and stays", async () => {
  const { f, a } = s3((real) => async (u, i) => (i?.method === "HEAD" ? new Response(null, { headers: { "content-length": String(6 * 1024 ** 3), etag: '"x-700"' } }) : real(u, i)));
  const s = await a.put("a.jpg", sampleBytes(50, 1), "image/jpeg");
  await expect(a.move(s.path, "t/a.jpg")).rejects.toMatchObject({ code: "invalid" });
  expect([...f.objects.keys()]).toEqual(["pix/a.jpg"]);
});

it("Azure: a copy still under way is not taken for done", async () => {
  const seen: string[] = [];
  const headers = { "content-length": "50", "content-md5": "AAAAAAAAAAAAAAAAAAAAAA==" };
  const a = new AzureBlobAdapter({ url: "https://acc.blob.test", account: "acc", container: "c", accountKey: "sv=1&sig=abc" }, async (u, i) => {
    const url = new URL(u);
    seen.push(`${i?.method} ${url.pathname}`);
    if (i?.method === "PUT") return new Response(null, { status: 202, headers: { "x-ms-copy-status": "pending" } });
    return new Response(null, { headers: { ...headers, ...(url.pathname.endsWith("t/a.jpg") ? { "x-ms-copy-status": "failed" } : {}) } });
  });
  await expect(a.move("a.jpg", "t/a.jpg")).rejects.toMatchObject({ code: "unavailable" });
  expect(seen.some((s) => s.startsWith("DELETE"))).toBe(false);
});

it("Drive: moved files are together in one folder, and are none of the connection's any more", async () => {
  const d = fakeDrive({ token: "t" });
  const a = new DriveAdapter({ accessToken: "t", folderId: "folder00000001" }, d.fetchFn);
  const [x, y] = [await a.put(`${"long/".repeat(60)}x.jpg`, sampleBytes(50, 1), "image/jpeg"), await a.put("y.jpg", sampleBytes(60, 2), "image/jpeg")];
  const { cursor } = await a.changes(null);
  expect((await a.move(x.path, ".photos/trash/x.jpg"))?.path).toBe(x.path);
  await a.move(y.path, ".photos/trash/y.jpg");
  const folders = [...d.files.values()].filter((f) => f.mimeType.endsWith(".folder"));
  expect(folders.map((f) => [f.name, f.parents])).toEqual([["trash", ["folder00000001"]]]);
  expect([d.files.get(x.path)!, d.files.get(y.path)!].map((f) => [f.name, f.parents, f.appProperties])).toEqual([
    ["x.jpg", [folders[0]!.id], { pixelrollKey: ".photos/trash/x.jpg" }],
    ["y.jpg", [folders[0]!.id], { pixelrollKey: ".photos/trash/y.jpg" }],
  ]);
  expect((await a.list()).entries).toEqual([]);
  expect((await a.changes(cursor)).removed).toEqual(expect.arrayContaining([{ path: x.path }, { path: y.path }]));
});
