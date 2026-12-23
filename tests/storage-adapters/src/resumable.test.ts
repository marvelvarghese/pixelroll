import { AzureBlobAdapter, BoxAdapter, DriveAdapter, DropboxAdapter, OneDriveAdapter, S3Adapter, WebDavAdapter, type FetchFn, type OpenUpload } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeBox } from "./fakes/box";
import { fakeDrive } from "./fakes/drive";
import { fakeDropbox } from "./fakes/dropbox";
import { fakeOneDrive } from "./fakes/onedrive";
import { fakeS3 } from "./fakes/s3";
import { fakeWebDav, type DavOptions } from "./fakes/webdav";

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

describe("Dropbox", () => {
  const body = sampleBytes(8 * MIB + 3, 6);
  it("knows how far it is from the refusal of a wrong offset, and that a finished file is finished", async () => {
    const d = fakeDropbox({ token: "t" });
    const lost = losing(d.fetchFn, (u) => u.endsWith("append_v2") || u.endsWith("finish"));
    const a = new DropboxAdapter({ accessToken: "t" }, lost.f);
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    lost.arm();
    await expect(a.resumable.append(u, 0, body.subarray(0, 8 * MIB))).rejects.toThrow("connection lost");
    expect(await a.resumable.held(u)).toEqual({ bytes: 8 * MIB, parts: null });
    await a.resumable.append(u, 0, body.subarray(0, 8 * MIB));
    await a.resumable.append(u, 8 * MIB, body.subarray(8 * MIB));
    lost.arm();
    await expect(a.resumable.finish(u)).rejects.toThrow("connection lost");
    expect(await a.resumable.finish(u)).toMatchObject({ sizeBytes: body.byteLength });
    expect(d.files.size).toBe(1);
  });
});

describe("Box", () => {
  it("is not told to send its token anywhere else, and needs the whole file's SHA-1", async () => {
    const b = fakeBox({ token: "t" });
    const a = new BoxAdapter({ accessToken: "t", folderId: b.add("PixelRoll", "0") }, b.fetchFn);
    const body = sampleBytes(21_000_000, 7);
    let u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    await expect(a.resumable.held({ ...u, ref: { url: "https://box.com.evil.test/api/2.0/files/upload_sessions/S1" } })).rejects.toThrow("not a Box upload session");
    for (let at = 0; at < body.byteLength; at += u.partBytes) u = await a.resumable.append(u, at, body.subarray(at, at + u.partBytes));
    await expect(a.resumable.finish(u)).rejects.toThrow("SHA-1");
    await expect(a.resumable.finish(u, { sha1: "0".repeat(40), own: null })).rejects.toMatchObject({ code: "unavailable" });
    const deaf = new BoxAdapter({ accessToken: "t", folderId: "0" }, async (url, init) => (init?.method === "DELETE" ? new Response(null, { status: 503 }) : b.fetchFn(url, init)));
    await expect(deaf.resumable.cancel(u)).rejects.toMatchObject({ code: "unavailable" });
    await a.resumable.cancel(u);
    expect(b.sessions.size).toBe(0);
  });
});

describe("WebDAV", () => {
  const world = (o: Partial<DavOptions>) => {
    const dav = fakeWebDav({ user: "me", pass: "p", ...o });
    return { dav, a: new WebDavAdapter({ url: `https://dav.test${o.base ?? "/dav"}`, username: "me", password: "p", rootPath: "PixelRoll" }, dav.fetchFn) };
  };
  const body = sampleBytes(8 * MIB + 5, 8);

  it("starts over when Nextcloud forgot the upload after a day", async () => {
    const { dav, a } = world({ chunks: "take", base: "/remote.php/dav/files/me" });
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    await a.resumable.append(u, 0, body.subarray(0, 8 * MIB));
    dav.uploads.clear();
    expect(await a.resumable.held(u)).toBeNull();
  });

  it("leaves nothing behind when it is cut off while a file is put together", async () => {
    const dav = fakeWebDav({ user: "me", pass: "p" });
    let moves = 0;
    const cut: FetchFn = async (url, init) => (init?.method === "MOVE" && ++moves === 1 ? new Promise<Response>(() => undefined) : dav.fetchFn(url, init));
    const a = new WebDavAdapter({ url: "https://dav.test/dav", username: "me", password: "p", rootPath: "PixelRoll" }, cut);
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    await a.resumable.append(u, 0, body.subarray(0, 8 * MIB));
    await a.resumable.append(u, 8 * MIB, body.subarray(8 * MIB));
    void a.resumable.finish(u);
    while (!moves) await new Promise((r) => setTimeout(r, 2));
    expect(dav.files.size).toBe(3);
    expect(await a.resumable.finish(u)).toMatchObject({ sizeBytes: body.byteLength });
    expect([...dav.files.keys()]).toEqual([`PixelRoll/${KEY}`]);
  });

  it("keeps parts out of sight on a plain server, puts them together once, and takes no file it could not finish", async () => {
    const { dav, a } = world({});
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    await a.resumable.append(u, 0, body.subarray(0, 8 * MIB));
    expect([...dav.files.keys()].every((f) => f.startsWith("PixelRoll/.pixelroll/uploads/"))).toBe(true);
    await a.resumable.append(u, 8 * MIB, body.subarray(8 * MIB));
    await a.resumable.finish(u);
    expect([...dav.files.keys()]).toEqual([`PixelRoll/${KEY}`]);
    await expect(a.resumable.open(KEY, { sizeBytes: 3 * 1024 ** 3, contentType: type })).rejects.toMatchObject({ code: "invalid" });
  });

  it("puts no file together from a piece that was cut short", async () => {
    const { dav, a } = world({});
    const u = await a.resumable.open(KEY, { sizeBytes: body.byteLength, contentType: type });
    await a.resumable.append(u, 0, body.subarray(0, 8 * MIB));
    await a.resumable.append(u, 8 * MIB, body.subarray(8 * MIB));
    const first = [...dav.files.keys()].find((f) => f.endsWith("00001"))!;
    dav.files.set(first, { body: new Uint8Array(9), rev: 99 });
    expect(await a.resumable.held(u)).toEqual({ bytes: 0, parts: null });
    await expect(a.resumable.finish(u)).rejects.toMatchObject({ code: "invalid" });
    expect(dav.files.has(`PixelRoll/${KEY}`)).toBe(false);
  });
});

it("leaves a file alone that got an exclusive upload's name meanwhile, when that is cancelled", async () => {
  const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" });
  const next = fakeWebDav({ user: "me", pass: "p", chunks: "take", base: "/remote.php/dav/files/me" });
  const plain = fakeWebDav({ user: "me", pass: "p" });
  const box = fakeBox({ token: "t" });
  const adapters = [
    new S3Adapter({ endpoint: "https://s3.test", bucket: "photos", region: "auto", accessKeyId: "AKIAGOOD", secretAccessKey: "secret" }, s3.fetchFn),
    new WebDavAdapter({ url: "https://dav.test/remote.php/dav/files/me", username: "me", password: "p", rootPath: "PixelRoll" }, next.fetchFn),
    new WebDavAdapter({ url: "https://dav.test/dav", username: "me", password: "p", rootPath: "PixelRoll" }, plain.fetchFn),
    new DropboxAdapter({ accessToken: "t" }, fakeDropbox({ token: "t" }).fetchFn),
    new DriveAdapter({ accessToken: "t", folderId: "ourfolder0001" }, fakeDrive({ token: "t" }).fetchFn),
    new OneDriveAdapter({ accessToken: "t" }, fakeOneDrive({ token: "t" }).fetchFn),
    new BoxAdapter({ accessToken: "t", folderId: box.add("PixelRoll", "0") }, box.fetchFn),
  ];
  const theirs = new TextEncoder().encode("somebody's own file");
  for (const [i, a] of adapters.entries()) {
    const u = { ...(await a.resumable.open("clips/a.mov", { sizeBytes: 21_000_000, contentType: type, exclusive: true })), exclusive: true };
    const { path } = await a.put("clips/a.mov", theirs, type);
    await a.resumable.cancel(u);
    expect([i, a.provider, (await a.head(path))?.sizeBytes]).toEqual([i, a.provider, theirs.byteLength]);
  }
});

it("never asks a Worker to hold more than 32 MiB at once, even for the largest file a storage takes", async () => {
  const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" });
  const dav = fakeWebDav({ user: "me", pass: "p", chunks: "take", base: "/remote.php/dav/files/me" });
  const adapters = [
    new S3Adapter({ endpoint: "https://s3.test", bucket: "photos", region: "auto", accessKeyId: "AKIAGOOD", secretAccessKey: "secret" }, s3.fetchFn),
    new WebDavAdapter({ url: "https://dav.test/remote.php/dav/files/me", username: "me", password: "p", rootPath: "PixelRoll" }, dav.fetchFn),
    new DropboxAdapter({ accessToken: "t" }, fakeDropbox({ token: "t" }).fetchFn),
    new DriveAdapter({ accessToken: "t", folderId: "ourfolder0001" }, fakeDrive({ token: "t" }).fetchFn),
    new OneDriveAdapter({ accessToken: "t" }, fakeOneDrive({ token: "t" }).fetchFn),
    new AzureBlobAdapter({ url: "https://acct.blob.core.windows.net", account: "acct", container: "photos", accountKey: "a2V5" } as never, async () => new Response(null, { status: 404 })),
  ];
  for (const a of adapters) {
    const u = await a.resumable.open(KEY, { sizeBytes: a.resumable.maxBytes, contentType: type });
    expect([a.provider, u.partBytes <= 32 * MIB]).toEqual([a.provider, true]);
  }
});
