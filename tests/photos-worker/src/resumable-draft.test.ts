import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { fromImmichId } from "@saas/contracts/immich-ids";
import { readSha1Digest } from "@saas/contracts/resumable";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { readAssetData } from "@immich-gateway-worker/immich/resumable";
import { route as gateway } from "@immich-gateway-worker/router";
import { ANN, immichWorld, OWNER, read, type Reply } from "./immich-world";
import { pass, restoreGlobals } from "./hub-world";
import { dialects, interop } from "../interop/resumable.mjs";

// The IETF's resumable-upload draft, as Immich v4 has it (its pull request
// 22385) on a virtual server, and on the native API. The behaviours are those
// Immich asks of its own server, in tests of our own; where a Worker has to
// differ, the case says so.

afterEach(restoreGlobals);

const type = "application/partial-upload";
const digest = (b: Uint8Array) => `sha=:${createHash("sha1").update(b).digest("base64")}:`;
const about = (over = "") => `filename="test-image.jpg", file-created-at="2023-05-01T10:00:00Z", file-modified-at="2023-05-01T10:00:00Z"${over}`;
const INCONSISTENT = { type: "https://iana.org/assignments/http-problem-types#inconsistent-upload-length", title: "inconsistent length values for upload" };

type Said = Reply<{ id: string; status: string; message: string }>;

async function world() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("family");
  const token = await w.signIn(OWNER, server, "family");
  const raw = (method: string, path: string, headers: Record<string, string>, body?: Uint8Array | ReadableStream, as: string | null = token): Promise<Said> => {
    const length = body instanceof Uint8Array ? { "content-length": String(body.byteLength) } : body ? {} : { "content-length": "0" };
    return read(
      gateway(new Request(`https://gw.test/s/family/api${path}`, { method, headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...length, ...headers }, ...(body ? { body: body as never, duplex: "half" } : {}) } as RequestInit), w.env as never),
    );
  };
  const start = (file: Uint8Array, sent: Uint8Array, headers: Record<string, string> = {}, as?: string) =>
    raw("POST", "/uploads", { "repr-digest": digest(file), "x-immich-asset-data": about(), "upload-complete": sent.byteLength === file.byteLength ? "?1" : "?0", "upload-length": String(file.byteLength), "upload-draft-interop-version": "11", ...headers }, sent, as);
  const at = (r: Said) => r.res.headers.get("location")!.replace("/s/family/api", "");
  const resume = (where: string, offset: number, bytes: Uint8Array | ReadableStream, last: boolean, headers: Record<string, string> = {}, as?: string) =>
    raw("PATCH", where, { "content-type": type, "upload-offset": String(offset), "upload-complete": last ? "?1" : "?0", ...headers }, bytes, as);
  const head = (where: string, as?: string) => raw("HEAD", where, {}, undefined, as);
  const original = async (id: string) => new Uint8Array(await (await w.app("family", token, `/assets/${id}/original`)).res.arrayBuffer());
  return { ...w, server, token, raw, start, at, resume, head, original };
}
const said = (r: Said) => Object.fromEntries(["upload-complete", "upload-offset", "upload-length"].map((k) => [k, r.res.headers.get(k)]).filter(([, v]) => v !== null));

const file = sampleBytes(150_000, 3);

describe("starting an upload", () => {
  it("takes the whole file in one request, and describes it as it was described", async () => {
    const w = await world();
    const r = await w.start(file, file, { "x-immich-asset-data": about(', is-favorite, visibility=archive, icloud-id="cloud/1"') });
    expect([r.status, said(r), r.body.status]).toEqual([200, { "upload-complete": "?1", "upload-offset": "150000" }, "created"]);
    expect(Buffer.compare(await w.original(r.body.id), file)).toBe(0);
    const a = await w.app("family", w.token, `/assets/${r.body.id}`);
    expect(a.body).toMatchObject({ originalFileName: "test-image.jpg", isFavorite: true, visibility: "archive", fileCreatedAt: "2023-05-01T10:00:00.000Z" });
    // What is in the archive is not counted in the timeline.
    expect((await w.app<unknown[]>("family", w.token, "/timeline/buckets?visibility=timeline")).body).toEqual([]);
  });

  it.each([["the final RFC, which has no interop version", undefined], ["draft 04", "6"], ["draft 16", "11"]])("goes on with %s", async (_n, version) => {
    const w = await world();
    const headers: Record<string, string> = version ? { "upload-draft-interop-version": version } : {};
    const r = await w.raw("POST", "/uploads", { "repr-digest": digest(file), "x-immich-asset-data": about(), "upload-complete": "?0", "upload-length": String(file.byteLength), ...headers });
    expect([r.status, said(r)]).toEqual([201, { "upload-complete": "?0", "upload-offset": "0" }]);
    expect(r.res.headers.get("location")).toMatch(/^\/s\/family\/api\/uploads\/[0-9a-f-]{36}$/);
    expect(r.res.headers.get("upload-limit")).toMatch(/^min-size=1, max-append-size=99614720, max-age=5\d{5}$/);
    const done = await w.resume(w.at(r), 0, file, true);
    expect([done.status, said(done), done.body.status]).toEqual([200, { "upload-complete": "?1", "upload-offset": "150000" }, "created"]);
    expect(said(await w.head(w.at(r)))).toEqual({ "upload-complete": "?1", "upload-offset": "150000", "upload-length": "150000" });
  });

  it("takes a request without Upload-Complete for a whole file, sent the plain way", async () => {
    const w = await world();
    const r = await w.raw("POST", "/uploads", { "repr-digest": digest(file), "x-immich-asset-data": about(), "upload-complete": "true" }, file);
    expect([r.status, r.body.status, said(r)]).toEqual([200, "created", {}]);
  });

  it("answers a file that is there with what it became, and starts nothing", async () => {
    const w = await world();
    const first = await w.start(file, file);
    for (const sent of [file, file.subarray(0, 10)]) {
      const r = await w.start(file, sent);
      expect([r.status, r.body, said(r), r.res.headers.get("location")]).toEqual([200, { id: first.body.id, status: "duplicate" }, { "upload-complete": "?1" }, null]);
    }
  });

  it("says nothing of someone else's locked photo that is the same file", async () => {
    const w = await world();
    const lib = await w.libraryOf(OWNER);
    await w.letIn(OWNER, ANN, "editor");
    await w.start(file, file, { "x-immich-asset-data": about(", visibility=locked") });
    const [asset] = (await (w.env.DB_IDX_00 as D1Database).prepare("SELECT id, library_id, visibility FROM photos_asset").all<{ id: string }>()).results;
    expect(asset).toMatchObject({ library_id: lib, visibility: "locked" });
    const send = (who: string) => w.photos(`/libraries/${lib}/assets`, { actor: who, method: "POST", headers: { "upload-complete": "?0", "upload-length": String(file.byteLength), "content-length": "0", "repr-digest": digest(file), "content-type": "image/jpeg", "x-pixelroll-filename": "a.jpg" } });
    const r = await send(ANN);
    expect([r.status, await r.text()]).toEqual([409, expect.not.stringContaining(asset!.id)]);
    expect(await (await send(OWNER)).json()).toMatchObject({ data: { duplicate: true, asset: { id: asset!.id } } });
  });

  it("goes on with a part of the same file when all of it is sent again", async () => {
    const w = await world();
    const part = await w.start(file, file.subarray(0, 512));
    const all = await w.start(file, file);
    expect([all.status, all.body.status]).toEqual([200, "created"]);
    expect(said(await w.head(w.at(part)))).toMatchObject({ "upload-complete": "?1" });
    expect(Buffer.compare(await w.original(all.body.id), file)).toBe(0);
  });

  it.each([
    ["a length that is not the content's", { "upload-complete": "?1", "upload-length": "2000" }, 1000],
    ["more content than its length", { "upload-complete": "?0", "upload-length": "500" }, 1000],
  ])("refuses %s", async (_n, headers, size) => {
    const w = await world();
    const r = await w.start(file, file.subarray(0, size), headers);
    expect([r.status, r.body, said(r)]).toEqual([400, INCONSISTENT, { "upload-complete": "?0" }]);
    expect(r.res.headers.get("content-type")).toBe("application/problem+json; charset=utf-8");
  });

  it("refuses an unfinished upload without a length, and says what may be sent", async () => {
    const w = await world();
    const r = await w.raw("POST", "/uploads", { "repr-digest": digest(file), "x-immich-asset-data": about(), "upload-complete": "?0" }, file.subarray(0, 10));
    expect([r.status, said(r), r.res.headers.get("upload-limit")]).toEqual([400, { "upload-complete": "?0" }, "min-size=1, max-append-size=99614720"]);
  });

  it.each([
    ["no asset data", { "x-immich-asset-data": "" }],
    ["no digest", { "repr-digest": "" }],
    ["a digest of another kind", { "repr-digest": "sha-256=:qUqP5cyxm6YcTAhz05Hph5gvu9M=:" }],
    ["asset data without a name", { "x-immich-asset-data": 'file-created-at="2023-05-01T10:00:00Z", file-modified-at="2023-05-01T10:00:00Z"' }],
    ["a kind of file it does not take", { "x-immich-asset-data": about().replace(".jpg", ".txt") }],
  ])("refuses %s", async (_n, headers) => {
    const w = await world();
    expect((await w.start(file, file, headers)).status).toBe(400);
  });

  it("does not keep a file that is not the one announced, in one request or several", async () => {
    const w = await world();
    const wrong = { "repr-digest": digest(sampleBytes(10, 9)) };
    const one = await w.start(file, file, wrong);
    expect([one.status, one.body.message, said(one)]).toEqual([400, "File on server does not match provided checksum", { "upload-complete": "?0" }]);
    const part = await w.start(file, file.subarray(0, 100), wrong);
    const end = await w.resume(w.at(part), 100, file.subarray(100), true);
    expect([end.status, end.body.message]).toEqual([400, "File on server does not match provided checksum"]);
    expect((await w.head(w.at(part))).status).toBe(404);
    expect([...w.s3.objects.keys()].filter((k) => !k.includes(".pixelroll/"))).toEqual([]);
  });

  it("joins a live photo's video to its still", async () => {
    const w = await world();
    const clip = sampleBytes(5000, 8);
    const video = await w.start(clip, clip, { "x-immich-asset-data": about().replace(".jpg", ".mov") });
    expect(video.status).toBe(200);
    const still = await w.start(file, file, { "x-immich-asset-data": about(`, live-photo-video-id="${video.body.id}"`) });
    expect(still.status).toBe(200);
    expect(await w.native(OWNER, `/assets/${fromImmichId(still.body.id, "ast")}`)).toMatchObject({ kind: "live" });
    expect((await w.start(clip, clip, { "x-immich-asset-data": about(', live-photo-video-id="nonsense"') })).status).toBe(400);
  });
});

describe("going on", () => {
  it("adds what comes at any byte, and keeps it", async () => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 10_000)));
    const r = await w.resume(where, 10_000, file.subarray(10_000, 100_000), false);
    expect([r.status, said(r)]).toEqual([204, { "upload-complete": "?0", "upload-offset": "100000" }]);
    // The object may be put out of memory between two requests.
    for (const o of w.uploads.all.values()) (o.object as unknown as { memory: null }).memory = null;
    const h = await w.head(where);
    expect([h.status, said(h), h.res.headers.get("cache-control")]).toEqual([204, { "upload-complete": "?0", "upload-offset": "100000", "upload-length": "150000" }, "no-store"]);
    const wrong = await w.resume(where, 10_000, file.subarray(10_000, 20_000), false);
    expect([wrong.status, wrong.body, said(wrong)]).toEqual([409, expect.objectContaining({ type: expect.stringContaining("#mismatching-upload-offset"), "expected-offset": 100_000, "provided-offset": 10_000 }), { "upload-complete": "?0", "upload-offset": "100000" }]);
    const end = await w.resume(where, 100_000, file.subarray(100_000), true);
    expect([end.status, end.body.status]).toEqual([200, "created"]);
    expect(Buffer.compare(await w.original(end.body.id), file)).toBe(0);
    // Nothing of it stays with PixelRoll.
    expect([...w.uploads.all.values()].every((o) => o.storage.data.size === 0)).toBe(true);
    const again = await w.resume(where, 150_000, new Uint8Array(), true);
    expect([again.status, again.body, said(again)]).toEqual([200, { id: end.body.id, status: "duplicate" }, { "upload-complete": "?1" }]);
  });

  it("puts parts together across many odd appends of a file larger than one", async () => {
    const w = await world();
    const big = sampleBytes(16 * 1024 * 1024 * 2 + 4321, 12);
    const where = w.at(await w.start(big, big.subarray(0, 1)));
    let offset = 1;
    for (let i = 0; offset < big.byteLength; i++) {
      const n = Math.min(big.byteLength - offset, 1 + ((i * 2_654_435) % 7_000_000));
      const r = await w.resume(where, offset, big.subarray(offset, offset + n), offset + n === big.byteLength);
      offset += n;
      if (offset < big.byteLength) expect([r.status, said(r)["upload-offset"]]).toEqual([204, String(offset)]);
      else expect([r.status, Buffer.compare(await w.original(r.body.id), big)]).toEqual([200, 0]);
    }
  });

  it.each([
    ["another length", 512, 1000, false, { "upload-length": "9999" }],
    ["an end that comes too soon", 512, 1000, true, {}],
    ["content past its length", 512, 149_600, false, {}],
  ])("ends the upload at %s", async (_n, offset, size, last, headers) => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 512)));
    const r = await w.resume(where, offset, sampleBytes(size), last, headers);
    expect([r.status, r.body, said(r)]).toEqual([400, INCONSISTENT, { "upload-complete": "?0" }]);
    expect((await w.head(where)).status).toBe(404);
    expect(w.s3.uploads.size).toBe(0);
  });

  it.each([
    ["another content type", { "content-type": "application/octet-stream" }, 415],
    ["an encoded part", { "content-encoding": "gzip" }, 415],
    ["no offset", { "upload-offset": "" }, 400],
    ["an offset below nothing", { "upload-offset": "-1" }, 400],
    ["no word on whether it is the last", { "upload-complete": "" }, 400],
  ])("refuses %s", async (_n, headers, status) => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 512)));
    const r = await w.resume(where, 512, file.subarray(512), true, headers);
    expect([r.status, said(r)]).toEqual([status, { "upload-complete": "?0" }]);
    expect(said(await w.head(where))["upload-offset"]).toBe("512");
  });

  it("stops a request that hangs when the client comes back to ask, and keeps every byte it had", async () => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 1000)));
    const hanging = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(file.slice(1000, 2000)) });
    const first = w.resume(where, 1000, hanging, true);
    await new Promise((r) => setTimeout(r, 150));
    expect(said(await w.head(where))["upload-offset"]).toBe("2000");
    expect((await first).status).toBe(409);
    expect((await w.resume(where, 2000, file.subarray(2000), true)).status).toBe(200);
  });

  it("does not take a last request that was cut off for the end of the file", async () => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 1000)));
    const cut = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(file.slice(1000, 5000));
        c.close();
      },
    });
    expect((await w.resume(where, 1000, cut, true, { "content-length": "149000" })).status).toBe(400);
    expect(said(await w.head(where))["upload-offset"]).toBe("5000");
    expect((await w.resume(where, 5000, file.subarray(5000), true)).status).toBe(200);
  });

  it("answers with the photo when the same file came another way meanwhile", async () => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 1000)));
    const other = await w.native<{ asset: { id: string } }>(OWNER, `/libraries/${await w.libraryOf(OWNER)}/assets`, { method: "POST", body: file as never, headers: { "content-type": "image/jpeg" } });
    const r = await w.resume(where, 1000, file.subarray(1000), true);
    expect([r.status, r.body.status, fromImmichId(r.body.id, "ast")]).toEqual([200, "duplicate", other.asset.id]);
  });
});

describe("whose it is, and giving it up", () => {
  it("is not found by anyone else, and they cannot stop it", async () => {
    const w = await world();
    const ann = await w.signIn(ANN, w.server, "family");
    const where = w.at(await w.start(file, file.subarray(0, 1000)));
    let more: ReadableStreamDefaultController<Uint8Array>;
    const going = w.resume(where, 1000, new ReadableStream<Uint8Array>({ start: (c) => void ((more = c), c.enqueue(file.slice(1000, 3000))) }), true);
    await new Promise((r) => setTimeout(r, 100));
    expect((await w.head(where, ann)).status).toBe(404);
    expect((await w.resume(where, 1000, file.subarray(1000), true, {}, ann)).status).toBe(404);
    expect((await w.raw("DELETE", where, {}, undefined, ann)).status).toBe(404);
    expect((await w.raw("HEAD", where, {}, undefined, null)).status).toBe(401);
    more!.enqueue(file.slice(3000));
    more!.close();
    expect((await going).status).toBe(200);
  });

  it("is given up with DELETE, and a finished one is not", async () => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 1000)));
    expect((await w.raw("DELETE", where, {})).status).toBe(204);
    expect([(await w.head(where)).status, w.s3.uploads.size]).toEqual([404, 0]);
    expect((await w.resume(where, 1000, file.subarray(1000), true)).status).toBe(404);
    const done = await w.start(file, file.subarray(0, 10));
    await w.resume(w.at(done), 10, file.subarray(10), true);
    const r = await w.raw("DELETE", w.at(done), {});
    expect([r.status, r.body.message]).toEqual([400, "Upload is already complete"]);
  });

  it("ends after its age, as it said it would", async () => {
    const w = await world();
    const where = w.at(await w.start(file, file.subarray(0, 1000)));
    pass(6 * 86_400_000 + 1000);
    await w.uploads.ring();
    expect((await w.head(where)).status).toBe(404);
  });

  it("says before anyone signs in what may be sent", async () => {
    const w = await world();
    const r = await w.raw("OPTIONS", "/uploads", {}, undefined, null);
    expect([r.status, r.res.headers.get("accept-patch"), r.res.headers.get("upload-limit")]).toEqual([200, type, "min-size=1, max-append-size=99614720"]);
  });
});

it("leaves an upload to a library of another server alone, and does not show it", async () => {
  const w = await world();
  const where = w.at(await w.start(file, file.subarray(0, 1000)));
  const list = (headers: Record<string, string> = {}) => w.json<{ state: string }[]>("/uploads", { headers, actor: OWNER });
  expect(await list({ "x-photos-libraries": "lib_00000000000000000000000000" })).toEqual([]);
  expect(await list()).toMatchObject([{ state: "open" }]);
  expect((await w.head(where)).status).toBe(204);
});

describe("a client written from the draft alone", () => {
  it("uploads over a real connection that it cuts itself, and is told when it is wrong", async () => {
    const w = await world();
    const server = createServer((req, res) => {
      const body = req.method === "POST" || req.method === "PATCH" ? { body: Readable.toWeb(req), duplex: "half" } : {};
      gateway(new Request(`https://gw.test${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...body } as RequestInit), w.env as never).then(
        async (r) => res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer())),
        () => res.destroy(),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const d = dialects.immich({ server: `http://127.0.0.1:${(server.address() as { port: number }).port}/s/family`, key: "" });
      const { id, sha256 } = await interop({ ...d, headers: { authorization: `Bearer ${w.token}` } }, 40_000_777);
      expect(createHash("sha256").update(await w.original(id)).digest("hex")).toBe(sha256);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 60_000);
});

describe("what the headers say", () => {
  it.each([
    ['filename="a b.jpg", is-favorite', { filename: "a b.jpg", "is-favorite": true }],
    ['filename=%"%c3%a9t%c3%a9.jpg", is-favorite=?0', { filename: "été.jpg", "is-favorite": false }],
    ['filename="q\\"uo\\\\te.jpg";x=1, visibility=locked', { filename: 'q"uo\\te.jpg', visibility: "locked" }],
    ["", null],
    ['filename="open', null],
    ["filename=%\"%ff\"", null],
    ['a="1",', null],
    ["Upper=1", null],
  ])("%s", (v, out) => expect(readAssetData(v)).toEqual(out));

  it("reads a SHA-1 among other digests, and nothing that is not one", () => {
    expect(readSha1Digest("sha-256=:AAAA:, sha=:qUqP5cyxm6YcTAhz05Hph5gvu9M=:")).toBe("a94a8fe5ccb19ba61c4c0873d391e987982fbbd3");
    expect([readSha1Digest(null), readSha1Digest("sha=:short:"), readSha1Digest("sha=qUqP5cyxm6YcTAhz05Hph5gvu9M=")]).toEqual([null, null, null]);
  });
});
