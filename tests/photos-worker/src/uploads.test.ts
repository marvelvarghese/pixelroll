import { createHash } from "node:crypto";
import type { PhotoUpload, StartedUpload, UploadLinks } from "@saas/contracts/photos";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { sweepUploads } from "@photos-worker/uploads";
import { data, errorCode, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

// Large uploads as deployed (PXU-1, PXU-2): the real routers and Durable Objects
// over a bucket that behaves like S3. The "browser" below has the addresses it
// was given and nothing else.

const MIB = 1024 * 1024;
const PART = 16 * MIB;
const sha1 = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");
const body = sampleBytes(2 * PART + 1234, 7);
const file = (over: Record<string, unknown> = {}) => ({ filename: "Été.mov", type: "video/quicktime", sizeBytes: body.byteLength, checksum: sha1(body), takenAt: "2026-07-01T10:00:00Z", ...over });
type World = Awaited<ReturnType<typeof photosWorld>>;

afterEach(restoreGlobals);

async function world() {
  const w = await photosWorld();
  await w.connect();
  const start = async (over: Record<string, unknown> = {}, actor?: string) => {
    const s = await w.post<StartedUpload>(`/libraries/${w.libraryId}/uploads`, file(over), actor);
    if (s.duplicate) throw new Error("a duplicate");
    return s.upload;
  };
  const links = async (u: PhotoUpload, parts: number[]) => (await w.post<UploadLinks>(`/uploads/${u.id}/links`, { parts })) as Extract<UploadLinks, { kind: "parts" }>;
  /** What the person's browser does: no actor, no session, only the address. */
  const send = async (u: PhotoUpload, ns: number[], from: Uint8Array = body) => {
    for (const { n, url } of (await links(u, ns)).parts) {
      const res = await w.s3.fetchFn(url, { method: "PUT", body: new Uint8Array(from.subarray((n - 1) * PART, n * PART)) });
      if (!res.ok) throw new Error(`part ${n}: ${res.status}`);
    }
  };
  const complete = (u: PhotoUpload, checksum: string | undefined = sha1(body), actor?: string) => w.photos(`/uploads/${u.id}:complete`, { method: "POST", body: JSON.stringify({ checksum }), headers: { "content-type": "application/json" }, ...(actor ? { actor } : {}) });
  const reserved = async () => {
    const [ledger] = [...w.ledgers.all.values()];
    return [...ledger!.storage.data].filter(([k]) => k.startsWith("rsv:")).length;
  };
  const used = async () => ([...[...w.ledgers.all.values()][0]!.storage.data].find(([k]) => k.startsWith("con:"))?.[1] as { usedBytes: number } | undefined)?.usedBytes ?? 0;
  const files = () => [...w.s3.objects.keys()].filter((k) => !k.includes(".pixelroll/"));
  const get = (u: PhotoUpload) => w.json<PhotoUpload>(`/uploads/${u.id}`);
  return { ...w, start, links, send, complete, reserved, used, files, get };
}

describe("a large upload, straight to the storage", () => {
  it("becomes a photo with one proven copy, and its bytes never pass through a Worker", async () => {
    const w = await world();
    const seen: number[] = [];
    const hub = w.env.STORAGE_HUB_WORKER as { fetch: (u: string, i?: RequestInit) => Promise<Response> };
    const real = hub.fetch;
    hub.fetch = (u, i) => (seen.push((i?.body as Uint8Array | undefined)?.byteLength ?? 0), real(u, i));
    const u = await w.start();
    expect(u).toMatchObject({ state: "open", filename: "Été.mov", partBytes: PART, receivedBytes: 0, direct: true, asset: null });
    expect(await w.reserved()).toBe(1);
    await w.send(u, [3, 1]);
    expect(await w.get(u)).toMatchObject({ receivedBytes: PART, parts: [1, 3] });
    await w.send(u, [2]);
    const res = await w.complete(u);
    expect(res.status).toBe(200);
    const done = await data<PhotoUpload>(res);
    expect(done).toMatchObject({ state: "done", duplicate: false, asset: { originalName: "Été.mov", kind: "video", takenAt: "2026-07-01T10:00:00.000Z", copies: { verified: 1, wanted: 1 } } });
    expect(Math.max(...seen)).toBe(0);
    expect([await w.reserved(), await w.used(), w.s3.uploads.size]).toEqual([0, body.byteLength, 0]);
    const got = await w.photos(`/assets/${done.asset!.id}/original`);
    expect(sha1(new Uint8Array(await got.arrayBuffer()))).toBe(sha1(body));
    // Asked again, it is the same photo.
    expect(await data<PhotoUpload>(await w.complete(u))).toMatchObject({ state: "done", asset: { id: done.asset!.id } });
    expect(await w.run()).toEqual([]);
    expect(await w.json(`/assets/${done.asset!.id}`)).toMatchObject({ thumbnail: "ready", details: { folder: "2026/07" } });
    // The session forgets it, and with it the handle on the storage.
    expect([...w.uploads.all.values()].every((o) => o.storage.data.size === 0)).toBe(true);
  });

  it("goes on where it was cut off, as often as it is, from another tab too", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1]);
    const again = await w.start();
    expect(again).toMatchObject({ id: u.id, receivedBytes: PART, parts: [1] });
    await w.send(again, [2]);
    expect(await errorCode(await w.complete(again))).toEqual([409, "upload_incomplete"]);
    const third = await w.start();
    expect(third).toMatchObject({ id: u.id, parts: [1, 2] });
    await w.send(third, [2, 3]);
    expect((await w.complete(third)).status).toBe(200);
    expect(await w.post<StartedUpload>(`/libraries/${w.libraryId}/uploads`, file())).toMatchObject({ duplicate: true, asset: { originalName: "Été.mov" } });
  });

  it("does not believe a client about what it sent", async () => {
    const w = await world();
    const other = sampleBytes(body.byteLength, 8);
    const u = await w.start();
    await w.send(u, [1, 2, 3], other);
    expect(await errorCode(await w.complete(u))).toEqual([422, "checksum_mismatch"]);
    expect(await w.get(u)).toMatchObject({ state: "failed", error: { code: "checksum_mismatch" }, asset: null });
    expect([w.files(), await w.reserved(), await w.used()]).toEqual([[], 0, 0]);
    // The honest upload of the real file is not in its way.
    const v = await w.start();
    expect(v.id).not.toBe(u.id);
    await w.send(v, [1, 2, 3]);
    expect((await w.complete(v)).status).toBe(200);
  });

  it("does not believe the storage about what it holds", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const [up] = [...w.s3.uploads.values()];
    // Damaged on the way in, with a checksum that fits the damage.
    up!.parts.get(2)![5]! ^= 1;
    expect(await errorCode(await w.complete(u))).toEqual([422, "checksum_mismatch"]);
    expect(w.files()).toEqual([]);
  });

  it("checks again when the storage breaks off in the middle of being read, and is not fooled by a short read", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    let cut = 2;
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const res = await real(url, i);
      return new Headers(i?.headers).has("range") && cut-- > 0 ? new Response((await res.arrayBuffer()).slice(0, 100), { status: 206 }) : res;
    }) as typeof fetch;
    expect((await w.complete(u)).status).toBe(202);
    expect(await w.get(u)).toMatchObject({ state: "checking", receivedBytes: body.byteLength, asset: null });
    for (let i = 0; i < 3; i++) {
      pass(60_000);
      await w.uploads.ring();
    }
    expect(await w.get(u)).toMatchObject({ state: "done", asset: { copies: { verified: 1 } } });
  });

  it("is finished without its client, once every byte is there", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    expect(await sweepUploads(w.env as never)).toBe(0);
    pass(61 * 60_000);
    expect(await sweepUploads(w.env as never)).toBe(1);
    expect(await w.get(u)).toMatchObject({ state: "done" });
  });

  it("leaves nothing when it is cancelled, and nothing can be sent to it any more", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1]);
    const { parts } = await w.links(u, [2]);
    expect((await w.photos(`/uploads/${u.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await w.photos(`/uploads/${u.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await w.s3.fetchFn(parts[0]!.url, { method: "PUT", body: new Uint8Array(PART) })).status).toBe(404);
    expect([w.s3.uploads.size, w.files(), await w.reserved()]).toEqual([0, [], 0]);
    expect(await errorCode(await w.photos(`/uploads/${u.id}/links`, { method: "POST", body: '{"parts":[1]}' }))).toEqual([410, "upload_cancelled"]);
    expect(await w.json<PhotoUpload[]>("/uploads")).toEqual([]);
  });

  it("is given up after six days, with its parts and its space, even if the storage is down that day", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1]);
    pass(5 * 86_400_000);
    await w.uploads.ring();
    expect(await w.reserved()).toBe(1);
    pass(86_400_001);
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;
    await w.uploads.ring();
    expect([await w.reserved(), w.s3.uploads.size]).toEqual([0, 1]);
    globalThis.fetch = real;
    pass(86_400_000);
    await w.uploads.ring();
    expect(w.s3.uploads.size).toBe(0);
    expect(await w.get(u)).toMatchObject({ state: "failed", error: { code: "upload_expired" } });
  });

  it("says so when the storage dropped the parts", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1]);
    w.s3.uploads.clear();
    expect(await w.get(u)).toMatchObject({ state: "failed", error: { code: "upload_lost" } });
    expect((await w.start()).id).not.toBe(u.id);
  });
});

describe("a check that is cut off", () => {
  it("is taken up again after the object went down with it", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const real = globalThis.fetch;
    let reading = 0;
    let hang = true;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      if (!new Headers(i?.headers).has("range")) return real(url, i);
      reading++;
      return hang ? new Promise<Response>(() => undefined) : real(url, i);
    }) as typeof fetch;
    const until = async (n: number) => {
      while (reading < n) await new Promise((r) => setTimeout(r, 5));
    };
    void w.complete(u).then(undefined, () => undefined);
    await until(1);
    for (let n = 2; n <= 3; n++) {
      w.uploads.restart();
      pass(21 * 60_000);
      void w.uploads.ring();
      await until(n);
    }
    w.uploads.restart();
    hang = false;
    pass(21 * 60_000);
    await w.uploads.ring();
    expect(await w.get(u)).toMatchObject({ state: "done", asset: { copies: { verified: 1 } } });
    const row = await (w.env.DB_IDX_00 as D1Database).prepare("SELECT sha256 FROM photos_replica WHERE asset_id IS NOT NULL").first<{ sha256: string }>();
    expect(row!.sha256).toBe(createHash("sha256").update(body).digest("hex"));
  }, 60_000);

  it("is given up after twelve times", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const real = globalThis.fetch;
    let reading = 0;
    globalThis.fetch = (async (url: string, i?: RequestInit) => (new Headers(i?.headers).has("range") ? (reading++, new Promise<Response>(() => undefined)) : real(url, i))) as typeof fetch;
    const wait = async (ready: () => boolean) => {
      while (!ready()) await new Promise((r) => setTimeout(r, 5));
    };
    void w.complete(u).then(undefined, () => undefined);
    await wait(() => reading === 1);
    for (let n = 2; n <= 12; n++) {
      w.uploads.restart();
      pass(21 * 60_000);
      void w.uploads.ring();
      await wait(() => reading === n);
    }
    w.uploads.restart();
    pass(21 * 60_000);
    await w.uploads.ring();
    expect(reading).toBe(12);
    expect(await w.get(u)).toMatchObject({ state: "failed", error: { code: "storage_unavailable" } });
    expect([w.files(), await w.reserved()]).toEqual([[], 0]);
  }, 60_000);

  it("reads a slow storage in steps that are kept", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const real = globalThis.fetch;
    const ranges: string[] = [];
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const range = new Headers(i?.headers).get("range");
      if (range) {
        ranges.push(range);
        pass(9 * 60_000);
      }
      return real(url, i);
    }) as typeof fetch;
    expect((await w.complete(u)).status).toBe(202);
    for (let i = 0; i < 3; i++) {
      w.uploads.restart();
      pass(1);
      await w.uploads.ring();
    }
    expect(await w.get(u)).toMatchObject({ state: "done" });
    const [a, b] = [`bytes=0-${32 * MIB - 1}`, `bytes=${32 * MIB}-${body.byteLength - 1}`];
    // From the start once more, because the fast hash cannot be kept.
    expect(ranges).toEqual([a, a, b]);
  }, 60_000);

  it("answers with the photo when the client starts again after the check has ended", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const real = globalThis.fetch;
    let cut = 1;
    globalThis.fetch = (async (url: string, i?: RequestInit) => (new Headers(i?.headers).has("range") && cut-- > 0 ? new Response(null, { status: 500 }) : real(url, i))) as typeof fetch;
    expect((await w.complete(u)).status).toBe(202);
    pass(60_000);
    await w.uploads.ring();
    expect(await w.post<StartedUpload>(`/libraries/${w.libraryId}/uploads`, file())).toMatchObject({ duplicate: true, asset: { originalName: "Été.mov" } });
    expect(await w.reserved()).toBe(0);
  });
});

describe("a large upload, through PixelRoll", () => {
  const put = (w: World, u: PhotoUpload, offset: number, bytes: Uint8Array | ReadableStream) =>
    w.photos(`/uploads/${u.id}/content?offset=${offset}`, { method: "PUT", body: bytes as never, ...(bytes instanceof ReadableStream ? { duplex: "half" } : {}) } as never);
  const reads = (w: World) => w.s3.requests.filter((r) => r.method === "GET" && !r.url.searchParams.has("uploadId")).length;

  it("is hashed on the way, so it is proven without being read back", async () => {
    const w = await world();
    const u = await w.start();
    expect(u.sendBytes).toBe(3 * PART);
    expect(await data<PhotoUpload>(await put(w, u, 0, body.subarray(0, PART)))).toMatchObject({ receivedBytes: PART });
    // The object is dropped from memory between two requests, as it may be.
    for (const o of w.uploads.all.values()) (o.object as unknown as { memory: null }).memory = null;
    expect(await data<PhotoUpload>(await put(w, u, PART, body.subarray(PART)))).toMatchObject({ receivedBytes: body.byteLength });
    const before = reads(w);
    expect(await data<PhotoUpload>(await w.complete(u))).toMatchObject({ state: "done", asset: { copies: { verified: 1 } } });
    expect(reads(w)).toBe(before);
    const row = await (w.env.DB_IDX_00 as D1Database).prepare("SELECT sha256 FROM photos_replica WHERE asset_id IS NOT NULL").first<{ sha256: string }>();
    expect(row!.sha256).toBe(createHash("sha256").update(body).digest("hex"));
  });

  it("keeps whole parts of a request that breaks off, and goes on from there", async () => {
    const w = await world();
    const u = await w.start();
    const cut = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(body.slice(0, PART + 5000));
        c.error(new Error("connection lost"));
      },
    });
    // The error can overtake bytes that were sent before it: at most a part is lost.
    await put(w, u, 0, cut).catch(() => undefined);
    const ended = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(body.slice(0, PART + 5000));
        c.close();
      },
    });
    expect(await data<PhotoUpload>(await put(w, u, 0, ended))).toMatchObject({ receivedBytes: PART, state: "open" });
    await put(w, u, PART, body.subarray(PART));
    expect((await w.complete(u)).status).toBe(200);
  });

  it("skips bytes it has, and refuses to leave a gap", async () => {
    const w = await world();
    const u = await w.start();
    await put(w, u, 0, body.subarray(0, PART));
    const gap = await put(w, u, 2 * PART, body.subarray(2 * PART));
    expect(gap.status).toBe(409);
    expect(await gap.json()).toMatchObject({ error: { code: "upload_offset_mismatch", details: { receivedBytes: PART } } });
    expect(await data<PhotoUpload>(await put(w, u, 1000, body.subarray(1000)))).toMatchObject({ receivedBytes: body.byteLength });
    expect(await data<PhotoUpload>(await put(w, u, 0, body.subarray(0, 100)))).toMatchObject({ receivedBytes: body.byteLength });
    expect((await w.complete(u)).status).toBe(200);
  });

  it("notices other bytes sent over an overlap only by the whole file's checksum, and then keeps nothing", async () => {
    const w = await world();
    const u = await w.start();
    await put(w, u, 0, sampleBytes(PART, 99));
    await put(w, u, 0, body);
    expect(await errorCode(await w.complete(u))).toEqual([422, "checksum_mismatch"]);
    expect(w.files()).toEqual([]);
  });

  it("refuses more bytes than were announced", async () => {
    const w = await world();
    const u = await w.start();
    const more = new Uint8Array(body.byteLength + 1);
    more.set(body);
    expect(await errorCode(await put(w, u, 0, more))).toEqual([400, "upload_too_long"]);
  });

  it("lets a client that comes back take over from its own request that is stuck", async () => {
    const w = await world();
    const u = await w.start();
    let dropped = false;
    const stuck = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(body.slice(0, PART + 10)), cancel: () => void (dropped = true) });
    const first = put(w, u, 0, stuck);
    await new Promise((r) => setTimeout(r, 150));
    expect(await data<PhotoUpload>(await put(w, u, PART, body.subarray(PART)))).toMatchObject({ receivedBytes: body.byteLength });
    expect(await errorCode(await first)).toEqual([409, "upload_superseded"]);
    expect(dropped).toBe(true);
    expect((await w.complete(u)).status).toBe(200);
  });

  it("stays whole with two clients sending at once", async () => {
    const w = await world();
    const u = await w.start();
    const client = async () => {
      for (let i = 0; i < 20; i++) {
        const { receivedBytes } = await w.get(u);
        if (receivedBytes === body.byteLength) return;
        await put(w, u, receivedBytes, body.subarray(receivedBytes, receivedBytes + PART));
      }
    };
    await Promise.all([client(), client(), client()]);
    expect(await data<PhotoUpload>(await w.complete(u))).toMatchObject({ state: "done" });
  });

  it("takes over from the browser half way, and then reads the file back to prove it", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 3]);
    expect(await data<PhotoUpload>(await put(w, u, PART, body.subarray(PART)))).toMatchObject({ receivedBytes: body.byteLength });
    const before = reads(w);
    expect(await data<PhotoUpload>(await w.complete(u))).toMatchObject({ state: "done" });
    expect(reads(w)).toBeGreaterThan(before);
  });

  it("ends an upload the storage has forgotten, so that it can be started again", async () => {
    const w = await world();
    const u = await w.start();
    await put(w, u, 0, body.subarray(0, PART));
    w.s3.uploads.clear();
    expect(await w.get(u)).toMatchObject({ state: "open", receivedBytes: PART });
    expect(await errorCode(await put(w, u, PART, body.subarray(PART)))).toEqual([410, "upload_lost"]);
    expect(await w.get(u)).toMatchObject({ state: "failed", error: { code: "upload_lost" } });
    expect((await w.start()).id).not.toBe(u.id);
    expect(await w.reserved()).toBe(1);
  });

  it("asks Box's last part again when its answer was lost, because Box wants the whole file's checksum", async () => {
    const w = await photosWorld();
    await w.connectTo("box");
    const box = sampleBytes(21_000_000, 41);
    const { upload: u } = (await w.post<StartedUpload>(`/libraries/${w.libraryId}/uploads`, file({ sizeBytes: box.byteLength, checksum: sha1(box) }))) as { upload: PhotoUpload };
    const real = globalThis.fetch;
    let lose = true;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const res = await real(url, i);
      if (lose && new Headers(i?.headers).get("content-range")?.includes(`-${box.byteLength - 1}/`)) throw ((lose = false), new TypeError("connection lost"));
      return res;
    }) as typeof fetch;
    const send = (at: number) => w.photos(`/uploads/${u.id}/content?offset=${at}`, { method: "PUT", body: box.subarray(at) as never });
    expect((await send(0)).status).toBe(502);
    const complete = () => w.photos(`/uploads/${u.id}:complete`, { method: "POST", body: "{}" });
    const early = await complete();
    expect(early.status).toBe(409);
    const { error } = (await early.json()) as { error: { code: string; details: { receivedBytes: number } } };
    expect(error.code).toBe("upload_incomplete");
    expect((await send(error.details.receivedBytes)).status).toBe(200);
    expect(await data<PhotoUpload>(await complete())).toMatchObject({ state: "done" });
  }, 60_000);

  it("goes back to what the storage has when that is less than was thought", async () => {
    const w = await world();
    const u = await w.start();
    await put(w, u, 0, body.subarray(0, 2 * PART));
    const [up] = [...w.s3.uploads.values()];
    up!.parts.delete(2);
    const real = globalThis.fetch;
    let n = 0;
    globalThis.fetch = (async (url: string, i?: RequestInit) => (i?.method === "PUT" && url.includes("partNumber=3") && ++n === 1 ? new Response(null, { status: 500 }) : real(url, i))) as typeof fetch;
    expect((await put(w, u, 2 * PART, body.subarray(2 * PART))).status).toBe(502);
    expect(await w.get(u)).toMatchObject({ receivedBytes: PART });
    await put(w, u, PART, body.subarray(PART));
    expect((await w.complete(u)).status).toBe(200);
  });

  it("is not put back by someone who looks while a part is on its way", async () => {
    const w = await world();
    const u = await w.start();
    // Addresses were given out, so the storage is asked how much it has.
    await w.links(u, [1]);
    const real = globalThis.fetch;
    let looked: Promise<PhotoUpload> | null = null;
    let answer: () => void = () => undefined;
    const gate = new Promise<void>((r) => (answer = r));
    let lists = 0;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const res = await real(url, i);
      const isList = (i?.method ?? "GET") === "GET" && url.includes("uploadId=");
      // The second look is the visitor's: what it was told is old when it hears it.
      if (isList && ++lists === 2) await gate;
      if (i?.method === "PUT" && url.includes("partNumber=1")) {
        looked = w.get(u);
        while (lists < 2) await new Promise((r) => setTimeout(r, 1));
      }
      if (i?.method === "PUT" && url.includes("partNumber=2")) {
        answer();
        await looked;
      }
      return res;
    }) as typeof fetch;
    expect(await data<PhotoUpload>(await put(w, u, 0, body))).toMatchObject({ receivedBytes: body.byteLength });
    expect(lists).toBe(2);
    expect((await w.complete(u)).status).toBe(200);
  });

  it("goes on after the storage failed, or took a part and lost its answer", async () => {
    const w = await world();
    const u = await w.start();
    const real = globalThis.fetch;
    let n = 0;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const isPart = i?.method === "PUT" && url.includes("partNumber");
      if (isPart && ++n === 1) return new Response(null, { status: 500 });
      const res = await real(url, i);
      if (isPart && n === 3) throw new TypeError("connection lost");
      return res;
    }) as typeof fetch;
    expect((await put(w, u, 0, body)).status).toBe(502);
    expect(await w.get(u)).toMatchObject({ receivedBytes: 0 });
    expect((await put(w, u, 0, body)).status).toBe(502);
    expect(await w.get(u)).toMatchObject({ receivedBytes: PART });
    await put(w, u, PART, body.subarray(PART));
    expect((await w.complete(u)).status).toBe(200);
  });
});

describe("whose upload it is", () => {
  it("is there for the person who started it and nobody else", async () => {
    const w = await world();
    await w.share("usr_admin");
    const u = await w.start();
    for (const actor of ["usr_admin", "usr_viewer"]) {
      expect(await errorCode(await w.photos(`/uploads/${u.id}`, { actor }))).toEqual([404, "upload_not_found"]);
      expect(await errorCode(await w.photos(`/uploads/${u.id}`, { actor, method: "DELETE" }))).toEqual([404, "upload_not_found"]);
      expect(await errorCode(await w.photos(`/uploads/${u.id}/links`, { actor, method: "POST", body: '{"parts":[1]}' }))).toEqual([404, "upload_not_found"]);
      expect(await errorCode(await w.complete(u, sha1(body), actor))).toEqual([404, "upload_not_found"]);
      expect(await w.json<PhotoUpload[]>("/uploads", { actor })).toEqual([]);
    }
    expect((await w.photos(`/uploads/${u.id}`, { actor: "usr_stranger" })).status).toBe(404);
    // The same person, in another workspace of theirs.
    await w.photos("/tenants", { method: "POST", org: OTHER_ORG });
    expect(await errorCode(await w.photos(`/uploads/${u.id}`, { org: OTHER_ORG }))).toEqual([404, "upload_not_found"]);
  });

  it("is refused to someone who may only look, and to someone put out of the library since", async () => {
    const w = await world();
    await w.share("usr_viewer", "viewer");
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/uploads`, { actor: "usr_viewer", method: "POST", body: JSON.stringify(file()) }))).toEqual([403, "library_forbidden"]);
    await w.share("usr_admin");
    const u = await w.start({}, "usr_admin");
    const { parts } = await w.post<{ parts: { n: number; url: string }[] }>(`/uploads/${u.id}/links`, { parts: [1, 2, 3] }, "usr_admin");
    for (const { n, url } of parts) await w.s3.fetchFn(url, { method: "PUT", body: body.slice((n - 1) * PART, n * PART) });
    await w.json(`/libraries/${w.libraryId}/members/usr_admin`, { method: "DELETE" });
    expect(await errorCode(await w.complete(u, sha1(body), "usr_admin"))).toEqual([403, "library_forbidden"]);
    pass(61 * 60_000);
    await sweepUploads(w.env as never);
    expect([w.files(), await w.used()]).toEqual([[], 0]);
  });

  it("can still be given up by someone put out of the library, and is, if they do not", async () => {
    const w = await world();
    await w.share("usr_admin");
    const [u, v] = [await w.start({}, "usr_admin"), await w.start({ checksum: "0".repeat(40) }, "usr_admin")];
    await w.json(`/libraries/${w.libraryId}/members/usr_admin`, { method: "DELETE" });
    expect(await errorCode(await w.photos(`/uploads/${u.id}`, { actor: "usr_admin" }))).toEqual([403, "library_forbidden"]);
    expect((await w.photos(`/uploads/${u.id}`, { actor: "usr_admin", method: "DELETE" })).status).toBe(200);
    expect(await w.reserved()).toBe(1);
    expect(await w.json<PhotoUpload[]>("/uploads", { actor: "usr_admin" })).toEqual([]);
    expect([await w.reserved(), w.s3.uploads.size]).toEqual([0, 0]);
    expect(await w.control.prepare("SELECT state FROM photos_upload WHERE id = ?").bind(v.id).first()).toEqual({ state: "failed" });
  });

  it("leaves a file alone whose photo is being recorded when its person is put out", async () => {
    const w = await world();
    await w.share("usr_admin");
    const u = await w.start({}, "usr_admin");
    const { parts } = await w.post<{ parts: { n: number; url: string }[] }>(`/uploads/${u.id}/links`, { parts: [1, 2, 3] }, "usr_admin");
    for (const { n, url } of parts) await w.s3.fetchFn(url, { method: "PUT", body: body.slice((n - 1) * PART, n * PART) });
    await w.internal(`/v1/internal/tenants/${w.tenantId}/uploads/${u.id}/complete`, { method: "POST", body: JSON.stringify({ sha1: sha1(body) }) });
    // Somewhere else a request has claimed it, and has not written the photo yet.
    await w.control.prepare("UPDATE photos_upload SET state = 'checking', result_id = asset_id, updated_at = ? WHERE id = ?").bind(Date.now(), u.id).run();
    await w.json(`/libraries/${w.libraryId}/members/usr_admin`, { method: "DELETE" });
    await w.json("/uploads", { actor: "usr_admin" });
    expect(w.files()).toHaveLength(1);
    // That request died: some minutes later nobody is recording it.
    pass(6 * 60_000);
    await sweepUploads(w.env as never);
    expect([w.files(), await w.used()]).toEqual([[], 0]);
  });

  it("writes no photo when it comes to it so late that the file may be gone, and does when it is asked again", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const db = w.env.DB_CONTROL as { prepare: (sql: string) => unknown };
    const real = db.prepare;
    let stalls = 1;
    db.prepare = function (this: unknown, sql: string) {
      // Between claiming the upload and writing its photo.
      if (/UPDATE photos_upload SET[^?]*\?[^W]*result_id/.test(sql) && stalls-- > 0) pass(3 * 60_000);
      return real.call(db, sql);
    };
    await w.complete(u).then((r) => expect(r.status).toBeGreaterThanOrEqual(500), () => undefined);
    expect(stalls).toBe(0);
    const photos = () => (w.env.DB_IDX_00 as D1Database).prepare("SELECT count(*) AS n FROM photos_asset").first();
    expect([await photos(), w.files().length]).toEqual([{ n: 0 }, 1]);
    expect(await w.get(u)).toMatchObject({ state: "done", asset: { copies: { verified: 1 } } });
    expect(await photos()).toEqual({ n: 1 });
  });

  it("says nothing of someone else's locked photo that is the same file, before or after it is sent", async () => {
    const w = await world();
    await w.share("usr_admin");
    await w.send(await w.start(), [1, 2, 3]);
    const early = await w.start({}, "usr_admin");
    const { parts } = await w.post<{ parts: { n: number; url: string }[] }>(`/uploads/${early.id}/links`, { parts: [1, 2, 3] }, "usr_admin");
    for (const { n, url } of parts) await w.s3.fetchFn(url, { method: "PUT", body: body.slice((n - 1) * PART, n * PART) });
    const [mine] = await w.json<PhotoUpload[]>("/uploads");
    const { asset } = await data<PhotoUpload>(await w.complete(mine!));
    await (w.env.DB_IDX_00 as D1Database).prepare("UPDATE photos_asset SET visibility = 'locked' WHERE id = ?").bind(asset!.id).run();
    const refused = await w.photos(`/libraries/${w.libraryId}/uploads`, { actor: "usr_admin", method: "POST", body: JSON.stringify(file()) });
    expect([refused.status, await refused.text()]).toEqual([409, expect.not.stringContaining(asset!.id)]);
    const late = await w.complete(early, sha1(body), "usr_admin");
    expect([late.status, await late.text()]).toEqual([422, expect.not.stringContaining(asset!.id)]);
    expect(await w.json<PhotoUpload>(`/uploads/${early.id}`, { actor: "usr_admin" })).toMatchObject({ state: "failed", asset: null, error: { code: "conflict" } });
    expect([w.files().length, await w.used(), await w.reserved()]).toEqual([1, body.byteLength, 0]);
    // Its owner is told, as ever.
    expect(await w.post<StartedUpload>(`/libraries/${w.libraryId}/uploads`, file())).toMatchObject({ duplicate: true, asset: { id: asset!.id } });
  });

  it("is not finished for someone who has left the workspace, and waits while nobody can say", async () => {
    const w = await world();
    await w.share("usr_admin");
    const u = await w.start({}, "usr_admin");
    const { parts } = await w.post<{ parts: { n: number; url: string }[] }>(`/uploads/${u.id}/links`, { parts: [1, 2, 3] }, "usr_admin");
    for (const { n, url } of parts) await w.s3.fetchFn(url, { method: "PUT", body: body.slice((n - 1) * PART, n * PART) });
    const real = w.env.MEMBERSHIP_WORKER;
    w.env.MEMBERSHIP_WORKER = { fetch: async () => new Response(null, { status: 503 }) };
    pass(61 * 60_000);
    expect(await sweepUploads(w.env as never)).toBe(0);
    w.env.MEMBERSHIP_WORKER = { fetch: async () => Response.json({ data: { memberships: [] } }) };
    pass(61 * 60_000);
    expect(await sweepUploads(w.env as never)).toBe(1);
    w.env.MEMBERSHIP_WORKER = real;
    expect([w.files(), await w.reserved(), w.s3.uploads.size]).toEqual([[], 0, 0]);
  });

  it("keeps one of two people's uploads of the same file", async () => {
    const w = await world();
    await w.share("usr_admin");
    const [a, b] = [await w.start(), await w.start({}, "usr_admin")];
    expect(a.id).not.toBe(b.id);
    await w.send(a, [1, 2, 3]);
    const { parts } = await w.post<{ parts: { n: number; url: string }[] }>(`/uploads/${b.id}/links`, { parts: [1, 2, 3] }, "usr_admin");
    for (const { n, url } of parts) await w.s3.fetchFn(url, { method: "PUT", body: body.slice((n - 1) * PART, n * PART) });
    // The upload that was not needed is done before its file is taken away: anyone
    // who looks in between is told of the photo, and not of a failure.
    const states: unknown[] = [];
    const hub = w.env.STORAGE_HUB_WORKER as { fetch: (u: string, i?: RequestInit) => Promise<Response> };
    const real = hub.fetch;
    hub.fetch = async (u, i) => {
      if (i?.method === "DELETE" && u.includes("/uploads/")) states.push(await w.control.prepare("SELECT state FROM photos_upload WHERE id = ?").bind(/ups_\w+/.exec(u)![0]).first());
      return real(u, i);
    };
    const [x, y] = await Promise.all([w.complete(a), w.complete(b, sha1(body), "usr_admin")]);
    const [p, q] = [await data<PhotoUpload>(x), await data<PhotoUpload>(y)];
    expect(p.asset!.id).toBe(q.asset!.id);
    expect([p.duplicate, q.duplicate].sort()).toEqual([false, true]);
    expect(states).toEqual([{ state: "done" }]);
    expect([w.files().length, await w.used()]).toEqual([1, body.byteLength]);
  });

  it("completes once when asked twice at the same moment, and is cancelled or recorded, never both", async () => {
    const w = await world();
    const u = await w.start();
    await w.send(u, [1, 2, 3]);
    const all = await Promise.all([w.complete(u), w.complete(u)]);
    expect(new Set(await Promise.all(all.map(async (r) => (await data<PhotoUpload>(r)).asset?.id))).size).toBe(1);
    for (let i = 0; i < 5; i++) {
      const next = sampleBytes(PART + 10 + i, 100 + i);
      const v = await w.start({ sizeBytes: next.byteLength, checksum: sha1(next) });
      await w.send(v, [1, 2], next);
      const [, gone] = await Promise.all([w.complete(v, sha1(next)), new Promise((r) => setTimeout(r, i * 4)).then(() => w.photos(`/uploads/${v.id}`, { method: "DELETE" }))]);
      const now = await w.get(v);
      const named = await (w.env[`DB_IDX_00`] as D1Database).prepare("SELECT path FROM photos_replica WHERE asset_id IS NOT NULL").all<{ path: string }>();
      for (const { path } of named.results) expect(w.files()).toContain(path);
      expect([200, 409]).toContain(gone.status);
      expect(now.state === "done" ? 409 : 200).toBe(gone.status);
      expect(w.files().length).toBe(named.results.length);
    }
  }, 60_000);
});

describe("what is refused", () => {
  it.each([
    [{ sizeBytes: 0 }, 400, "validation_failed"],
    [{ sizeBytes: 1.5 }, 400, "validation_failed"],
    [{ checksum: "abc" }, 400, "validation_failed"],
    [{ filename: "" }, 400, "validation_failed"],
    [{ filename: "notes.txt", type: "text/plain" }, 415, "unsupported_media_type"],
    [{ sizeBytes: 700 * 1024 ** 3 }, 409, "large_upload_unsupported"],
    [{ liveVideoId: "ast_00000000000000000000000000" }, 400, "validation_failed"],
  ])("%j", async (over, status, code) => {
    const w = await world();
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/uploads`, { method: "POST", body: JSON.stringify(file(over)) }))).toEqual([status, code]);
    expect(await w.reserved()).toBe(0);
  });

  it("says the largest file a plain WebDAV server takes, and uses other storage that takes more", async () => {
    const w = await photosWorld();
    await w.connectTo("webdav");
    const post = () => w.photos(`/libraries/${w.libraryId}/uploads`, { method: "POST", body: JSON.stringify(file({ sizeBytes: 3 * 1024 ** 3 })) });
    const res = await post();
    expect([res.status, ((await res.json()) as { error: unknown }).error]).toEqual([409, expect.objectContaining({ code: "large_upload_unsupported", details: expect.objectContaining({ maxBytes: 2 * 1024 ** 3 }) })]);
    await w.connectTo("onedrive");
    expect((await post()).status).toBe(201);
  });

  it("goes to a connection that has the room, and to none when none has", async () => {
    const w = await photosWorld();
    await w.connect({ capBytes: 1000 });
    const post = () => w.photos(`/libraries/${w.libraryId}/uploads`, { method: "POST", body: JSON.stringify(file()) });
    expect(await errorCode(await post())).toEqual([409, "quota_exceeded"]);
    const big = await w.connect({ capBytes: 2 * body.byteLength - 1 });
    const started = await data<StartedUpload>(await post());
    expect(started.duplicate).toBe(false);
    const row = await w.control.prepare("SELECT connection_id FROM photos_upload").first<{ connection_id: string }>();
    expect(row!.connection_id).toBe(big.id);
    // The space of an open upload is taken: a second file finds none.
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/uploads`, { method: "POST", body: JSON.stringify(file({ checksum: "0".repeat(40) })) }))).toEqual([409, "quota_exceeded"]);
  });

  it("no more than 50 at a time", async () => {
    const w = await world();
    for (let i = 0; i < 50; i++) await w.start({ checksum: i.toString(16).padStart(40, "0") });
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/uploads`, { method: "POST", body: JSON.stringify(file()) }))).toEqual([409, "too_many_uploads"]);
  }, 60_000);

  it("links for parts it does not have, and never writes one down", async () => {
    const w = await world();
    const u = await w.start();
    const logged: string[] = [];
    const [warn, log, error] = [console.warn, console.log, console.error];
    console.warn = console.log = console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    try {
      expect(await errorCode(await w.photos(`/uploads/${u.id}/links`, { method: "POST", body: '{"parts":[4]}' }))).toEqual([400, "validation_failed"]);
      const res = await w.photos(`/uploads/${u.id}/links`, { method: "POST", body: '{"parts":[1]}' });
      expect(res.headers.get("cache-control")).toBe("no-store");
      await w.get(u);
    } finally {
      [console.warn, console.log, console.error] = [warn, log, error];
    }
    expect(logged.join()).not.toContain("X-Amz-Signature");
    const rows = JSON.stringify((await w.control.prepare("SELECT * FROM photos_upload").all()).results);
    expect(rows).not.toMatch(/uploadId|X-Amz|https?:/);
    expect(JSON.stringify(await w.get(u))).not.toMatch(/upload-1|https?:/);
  });
});
