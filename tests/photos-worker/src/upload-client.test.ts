import { createHash } from "node:crypto";
import { PixelRoll } from "@saas/sdk";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { uploadFile, type FileSource, type UploadFileOptions, type UploadProgress } from "@saas/upload-client";
import { ORG, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

// The upload client against the real routers and Durable Objects, with a
// network between them that a test can cut anywhere.

const PART = 16 * 1024 * 1024;
const sha1 = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");
const body = sampleBytes(3 * PART + 777, 31);

afterEach(restoreGlobals);

type Cut = (what: "api" | "storage", method: string, url: string) => "before" | "after" | null;

async function world(cut: Cut = () => null, provider?: Parameters<Awaited<ReturnType<typeof photosWorld>>["connectTo"]>[0]) {
  const w = await photosWorld();
  const other = provider && (await w.connectTo(provider));
  if (!provider) await w.connect();
  const sent = { api: 0, storage: 0, parts: [] as number[] };
  const lost = () => new TypeError("Failed to fetch");
  const through = async (what: "api" | "storage", url: string, init: RequestInit | undefined, go: () => Promise<Response>): Promise<Response> => {
    init?.signal?.throwIfAborted();
    const when = cut(what, init?.method ?? "GET", url);
    if (when === "before") throw lost();
    const res = await go();
    if (when === "after") throw lost();
    return res;
  };
  const sdk = new PixelRoll({
    baseUrl: "https://api.test",
    fetch: (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (init?.body && typeof init.body !== "string") sent.api += (init.body as Uint8Array).byteLength ?? (init.body as unknown as Blob).size;
      return through("api", url, init, () => w.photos(u.pathname.split("/photos")[1]! + u.search, { method: init?.method ?? "GET", ...(init?.body ? { body: init.body } : {}) }));
    }) as typeof fetch,
  });
  const storage = (async (url: string, init?: RequestInit) =>
    through("storage", url, init, async () => {
      const bytes = init!.body as Uint8Array;
      sent.storage += bytes.byteLength;
      sent.parts.push(Number(new URL(url).searchParams.get("partNumber")));
      return (other?.fetchFn ?? w.s3.fetchFn)(url, init);
    })) as typeof fetch;
  const source: FileSource = { name: "Holiday.mov", type: "video/quicktime", size: body.byteLength, slice: async (a, b) => body.slice(a, b) };
  const upload = (over: Partial<UploadFileOptions> = {}, src = source) => uploadFile(sdk.photoUploads, src, { orgId: ORG, libraryId: w.libraryId, fetch: storage, sleep: () => new Promise((r) => setTimeout(r, 1)), ...over });
  const stored = async (id: string) => sha1(new Uint8Array(await (await w.photos(`/assets/${id}/original`)).arrayBuffer()));
  const files = () => [...w.s3.objects.keys()].filter((k) => !k.includes(".pixelroll/")).length;
  return { ...w, sdk, sent, upload, stored, source, files };
}

it("sends a file straight to the storage, and says how it is getting on", async () => {
  const w = await world();
  const seen: UploadProgress[] = [];
  const { asset, duplicate } = await w.upload({ onProgress: (p) => seen.push(p) });
  expect([asset.originalName, duplicate, await w.stored(asset.id)]).toEqual(["Holiday.mov", false, sha1(body)]);
  expect([w.sent.api, w.sent.storage]).toEqual([0, body.byteLength]);
  expect([...new Set(seen.map((p) => p.phase))]).toEqual(["reading", "sending", "checking"]);
  const sending = seen.filter((p) => p.phase === "sending").map((p) => p.bytes);
  expect(sending).toEqual([...sending].sort((a, b) => a - b));
  expect(seen.at(-1)).toMatchObject({ bytes: body.byteLength, total: body.byteLength, via: "direct" });
  // The same file again is not sent.
  const again = await w.upload();
  expect([again.duplicate, again.asset.id, w.sent.storage]).toEqual([true, asset.id, body.byteLength]);
});

it("goes through PixelRoll when the storage lets no web page in", async () => {
  const w = await world((what) => (what === "storage" ? "before" : null));
  const via: unknown[] = [];
  const { asset } = await w.upload({ onProgress: (p) => via.push(p.via) });
  expect([await w.stored(asset.id), w.sent.storage, w.sent.api]).toEqual([sha1(body), 0, body.byteLength]);
  expect([...new Set(via)]).toEqual([null, "direct", "pixelroll"]);
}, 60_000);

it("finishes from the last part after the tab was closed, by itself or through PixelRoll", async () => {
  for (const via of ["auto", "pixelroll"] as const) {
    const w = await world();
    const tab = new AbortController();
    await expect(w.upload({ via, signal: tab.signal, parallel: 1, onProgress: (p) => p.phase === "sending" && p.bytes >= PART && tab.abort() })).rejects.toThrow();
    const [first] = await w.sdk.photoUploads.list(ORG);
    expect(first!.receivedBytes).toBeGreaterThanOrEqual(PART);
    const before = { ...w.sent };
    const { asset } = await w.upload({ via });
    expect(await w.stored(asset.id)).toBe(sha1(body));
    expect(w.sent.api + w.sent.storage - before.api - before.storage).toBe(body.byteLength - first!.receivedBytes);
  }
}, 60_000);

it("gets a file through a network that keeps failing, before and after the other side has heard", async () => {
  for (let seed = 1; seed <= 9; seed++) {
    let x = seed * 7919;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const w = await world(() => (random() < 0.15 ? "before" : random() < 0.15 ? "after" : null));
    const { asset } = await w.upload(seed % 3 === 0 ? { via: "pixelroll" } : {});
    expect([seed, await w.stored(asset.id), w.files()]).toEqual([seed, sha1(body), 1]);
  }
}, 60_000);

it("stops at once when what it is told is final", async () => {
  const w = await world();
  await expect(w.upload({ libraryId: "lib_00000000000000000000000000" })).rejects.toMatchObject({ code: "not_found" });
  let asked = 0;
  const lying: FileSource = { ...w.source, slice: async (a, b) => (asked++ < 1000 ? new Uint8Array(b - a) : new Uint8Array(0)) };
  await expect(w.upload({ checksum: sha1(body) }, lying)).rejects.toMatchObject({ code: "checksum_mismatch" });
  expect(w.files()).toBe(0);
});

it("sends the file again when the storage has forgotten the half it had, and gives the photo to every tab", async () => {
  const w = await world();
  let forgot = false;
  const forgetful = async (p: UploadProgress) => {
    if (forgot || p.phase !== "sending" || p.bytes < PART) return;
    forgot = true;
    w.s3.uploads.clear();
  };
  const { asset } = await w.upload({ via: "pixelroll", onProgress: (p) => void forgetful(p) });
  expect([forgot, await w.stored(asset.id), w.files()]).toEqual([true, sha1(body), 1]);

  const other = body.slice(5);
  const source = { ...w.source, size: other.byteLength, slice: async (a: number, b: number) => other.slice(a, b) };
  const tabs = await Promise.all([w.upload({ via: "pixelroll" }, source), w.upload({ via: "pixelroll" }, source), w.upload({}, source)]);
  expect(new Set(tabs.map((t) => t.asset.id)).size).toBe(1);
  expect(await w.stored(tabs[0]!.asset.id)).toBe(sha1(other));
}, 60_000);

it("gives up on a storage that never answers, and leaves the upload to go on with", async () => {
  const w = await world((what, method, url) => (what === "storage" ? "before" : what === "api" && method === "PUT" && url.includes("/content") ? "before" : null));
  await expect(w.upload()).rejects.toThrow("Failed to fetch");
  expect(await w.sdk.photoUploads.list(ORG)).toHaveLength(1);
});

describe("to each provider that is not a bucket", () => {
  // Drive and OneDrive let the browser send; the others need PixelRoll's credential.
  it.each([
    ["dropbox", "pixelroll"],
    ["box", "pixelroll"],
    ["webdav", "pixelroll"],
    ["pcloud", "pixelroll"],
    ["google-drive", "direct"],
    ["onedrive", "direct"],
  ] as const)("%s, %s, through a network that keeps failing", async (provider, way) => {
    let x = 4711;
    const random = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const w = await world(() => (random() < 0.12 ? "before" : random() < 0.12 ? "after" : null), provider);
    const via = new Set<unknown>();
    const { asset } = await w.upload({ onProgress: (p) => p.via && via.add(p.via) });
    expect(await w.stored(asset.id)).toBe(sha1(body));
    expect([...via]).toEqual([way]);
    expect(way === "direct" ? w.sent.api : w.sent.storage).toBe(0);
  }, 60_000);
});
