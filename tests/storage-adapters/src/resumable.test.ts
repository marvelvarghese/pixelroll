import { DriveAdapter, OneDriveAdapter, S3Adapter, type FetchFn, type OpenUpload } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeDrive } from "./fakes/drive";
import { fakeOneDrive } from "./fakes/onedrive";
import { fakeS3 } from "./fakes/s3";

// What the conformance suite cannot provoke: lost answers, pages, damaged and
// missing parts, links that are too old.

const KEY = "2026/12/ast_1.mov";
const type = "video/quicktime";
const MIB = 1024 * 1024;

/** Sends the request, and loses the answer. */
const losing = (fetchFn: FetchFn, when: (url: string, init?: RequestInit) => boolean) => {
  let armed = false;
  const f: FetchFn = async (url, init) => {
    const res = await fetchFn(url, init);
    if (!armed || !when(url, init)) return res;
    armed = false;
    await res.body?.cancel();
    throw new TypeError("connection lost");
  };
  return { f, arm: () => void (armed = true) };
};

describe("S3", () => {
  const cfg = { endpoint: "https://s3.test", bucket: "photos", region: "auto", accessKeyId: "AKIAGOOD", secretAccessKey: "secret" };
  const world = (partsPerPage?: number) => {
    const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD", ...(partsPerPage ? { partsPerPage } : {}) });
    const lost = losing(s3.fetchFn, (u, i) => i?.method === "POST" && u.includes("uploadId="));
    return { s3, lost, a: new S3Adapter(cfg, lost.f) };
  };
  const body = sampleBytes(16 * MIB * 2 + 5, 3);
  const send = async (a: S3Adapter, u: OpenUpload, ns: number[]) => {
    for (const n of ns) u = await a.resumable.append(u, (n - 1) * u.partBytes, body.subarray((n - 1) * u.partBytes, n * u.partBytes));
    return u;
  };

  it("proves the object from its parts when all went through us, and not when a browser sent one", async () => {
    const { a } = world();
    const u = await send(a, await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type }), [1, 2, 3]);
    expect(await a.resumable.finish(u)).toMatchObject({ verified: true, sizeBytes: body.byteLength });
    const v = await send(a, await a.resumable.open("b.mov", { sizeBytes: body.byteLength, contentType: type }), [1, 3]);
    const to = await a.resumable.links!(v, [2]);
    if (to.kind !== "parts") throw new Error("links are for parts");
    const part = body.slice(16 * MIB, 32 * MIB);
    const fetched = await a["fetchFn"](to.parts[0]!.url, { method: "PUT", body: part });
    expect(fetched.status).toBe(200);
    expect((await a.resumable.finish(v)).verified).toBeUndefined();
  });

  it("knows the file is there when the answer to publishing it was lost", async () => {
    const { a, lost } = world();
    const u = await send(a, await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type }), [1, 2, 3]);
    lost.arm();
    await expect(a.resumable.finish(u)).rejects.toThrow("connection lost");
    expect(await a.resumable.held(u)).toEqual({ bytes: body.byteLength, parts: null });
    expect(await a.resumable.finish(u)).toMatchObject({ verified: true, sizeBytes: body.byteLength });
  });

  it("reads parts page by page, and counts one of the wrong size as missing", async () => {
    const { a, s3 } = world(1);
    const u = await send(a, await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type }), [1, 2, 3]);
    expect(await a.resumable.held(u)).toEqual({ bytes: body.byteLength, parts: [1, 2, 3] });
    [...s3.uploads.values()][0]!.parts.set(2, new Uint8Array(7));
    expect(await a.resumable.held(u)).toEqual({ bytes: u.partBytes, parts: [1, 3] });
    await expect(a.resumable.finish(u)).rejects.toMatchObject({ code: "invalid" });
  });

  it("gives links that stop working after an hour, and with the upload", async () => {
    const { a, s3 } = world();
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    const to = await a.resumable.links!(u, [3]);
    if (to.kind !== "parts") throw new Error("links are for parts");
    const put = () => s3.fetchFn(to.parts[0]!.url, { method: "PUT", body: body.slice(32 * MIB) });
    expect((await put()).status).toBe(200);
    const now = Date.now;
    Date.now = () => now() + 61 * 60_000;
    expect((await put()).status).toBe(403);
    Date.now = now;
    await a.resumable.cancel(u);
    expect((await put()).status).toBe(404);
  });

  it("is held no more once the bucket drops it", async () => {
    const { a, s3 } = world();
    const u = await send(a, await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type }), [1]);
    s3.uploads.clear();
    expect(await a.resumable.held(u)).toBeNull();
  });
});

describe("Google Drive", () => {
  const body = sampleBytes(8 * MIB + 9, 4);
  it("sends the rest when Drive takes a part of a chunk, opens the session for the page that asked, and reports Drive's own SHA-1", async () => {
    const d = fakeDrive({ token: "t" });
    let origin: string | null = null;
    const a = new DriveAdapter({ accessToken: "t", folderId: "ourfolder0001" }, (u, i) => ((origin ??= new Headers(i?.headers).get("origin")), d.fetchFn(u, i)));
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type, origin: "https://app.test" });
    expect(origin).toBe("https://app.test");
    d.takeOnly = 256 * 1024;
    await a.resumable.append(u, 0, body.subarray(0, 8 * MIB));
    expect(await a.resumable.held(u)).toEqual({ bytes: 8 * MIB, parts: null });
    await a.resumable.append(u, 8 * MIB, body.subarray(8 * MIB));
    expect((await a.resumable.finish(u)).sha1).toMatch(/^[0-9a-f]{40}$/);
  });

  it("finds the file by its key when Drive has forgotten the session, and refuses a session elsewhere", async () => {
    const d = fakeDrive({ token: "t" });
    const forgetful: FetchFn = async (u, i) => (u.includes("upload_id=") && d.files.size ? Response.json({ error: { errors: [{ reason: "notFound" }] } }, { status: 404 }) : d.fetchFn(u, i));
    const a = new DriveAdapter({ accessToken: "t", folderId: "ourfolder0001" }, forgetful);
    const small = body.subarray(0, 100);
    const u = await a.resumable.open(KEY, { sizeBytes: 100, contentType: type });
    await a.resumable.append(u, 0, small);
    expect(await a.resumable.held(u)).toEqual({ bytes: 100, parts: null });
    await expect(a.resumable.held({ ...u, ref: { url: "https://evil.test/" } })).rejects.toThrow("not a Drive upload session");
  });
});

describe("an upload that is cancelled while its address is still out there", () => {
  const body = sampleBytes(300_000, 6);
  const finishing = (fetchFn: FetchFn) => {
    let url: string | null = null;
    const f: FetchFn = async (u, i) => {
      if (i?.method === "DELETE" && url && u === url) {
        const last = url;
        url = null;
        await fetchFn(last, { method: "PUT", headers: { "content-range": `bytes 0-${body.byteLength - 1}/${body.byteLength}` }, body });
      }
      return fetchFn(u, i);
    };
    return { f, at: (u: OpenUpload) => void (url = u.ref.url!) };
  };
  it("leaves no file when the browser's last bytes get in first, and says so when it was not cancelled", async () => {
    const drive = fakeDrive({ token: "t" });
    const race = finishing(drive.fetchFn);
    let down = false;
    const a = new DriveAdapter({ accessToken: "t", folderId: "ourfolder0001" }, async (u, i) => (down && i?.method === "DELETE" ? new Response(null, { status: 503 }) : race.f(u, i)));
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    down = true;
    await expect(a.resumable.cancel(u)).rejects.toMatchObject({ code: "unavailable" });
    down = false;
    race.at(u);
    await a.resumable.cancel(u);
    expect(await a.find(KEY)).toBeNull();

    const one = fakeOneDrive({ token: "t" });
    const second = finishing(one.fetchFn);
    const b = new OneDriveAdapter({ accessToken: "t" }, async (x, i) => (down && i?.method === "DELETE" ? new Response(null, { status: 503 }) : second.f(x, i)));
    const v = await b.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    down = true;
    await expect(b.resumable.cancel(v)).rejects.toMatchObject({ code: "unavailable" });
    down = false;
    second.at(v);
    await b.resumable.cancel(v);
    expect(one.files()).toEqual([]);
  });
});

describe("OneDrive", () => {
  const PART = 10 * MIB;
  const body = sampleBytes(PART + 11, 5);
  it("takes a repeated fragment for one it has, the last one too", async () => {
    const d = fakeOneDrive({ token: "t" });
    const a = new OneDriveAdapter({ accessToken: "t" }, d.fetchFn);
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    await expect(a.resumable.append(u, PART, body.subarray(PART))).rejects.toMatchObject({ code: "invalid" });
    await a.resumable.append(u, 0, body.subarray(0, PART));
    await a.resumable.append(u, 0, body.subarray(0, PART));
    await a.resumable.append(u, PART, body.subarray(PART));
    await a.resumable.append(u, PART, body.subarray(PART));
    expect(d.files()).toEqual(["ast_1.mov"]);
  });
});
