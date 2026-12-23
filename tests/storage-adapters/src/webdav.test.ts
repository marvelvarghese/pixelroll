import { WEBDAV_PRESETS, WebDavAdapter, writeStream, type AdapterError } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeWebDav, type DavOptions } from "./fakes/webdav";

const MIB = 1024 * 1024;
const world = (o: Partial<DavOptions> = {}, rootPath = "pixelroll") => {
  const dav = fakeWebDav({ user: "me", pass: "app-pass", ...o });
  return { dav, a: new WebDavAdapter({ url: `https://dav.test${o.base ?? "/dav"}`, username: "me", password: "app-pass", rootPath }, dav.fetchFn) };
};
const err = (p: Promise<unknown>) => p.then(() => null, (e: AdapterError) => e);
const stream = (b: Uint8Array) => new Blob([new Uint8Array(b)]).stream();

describe.each<[string, Partial<DavOptions>, string]>([
  ["a plain server", {}, "pixelroll"],
  ["Nextcloud, which hashes what it wrote", { hashes: true, base: "/remote.php/dav/files/me" }, "Photos/PixelRoll"],
  ["Nextcloud's uploads in chunks", { chunks: "take", base: "/remote.php/dav/files/me" }, "Photos/PixelRoll"],
  ["Nextcloud's address and no chunks behind it", { chunks: "refuse", base: "/remote.php/dav/files/me" }, "Photos"],
  ["absolute addresses, weak ETags, the folder listed last", { odd: true }, ""],
  ["no ranges, no quota, no ETag on PUT", { ignoreRange: true, noQuota: true, noPutEtag: true }, "pixelroll"],
])("WebDAV with %s (fake)", (_n, o, root) => {
  const { dav, a } = world(o, root);
  const denied = new WebDavAdapter({ url: `https://dav.test${o.base ?? "/dav"}`, username: "me", password: "wrong", rootPath: root }, dav.fetchFn);
  it.each(conformanceChecks(a, { denied }).map((c) => [c.name, c] as const))("%s", (_t, c) => c.run());
  it("left no file behind", () => expect([...dav.files.keys()]).toEqual([]));
  it("left no upload behind", () => expect([[...dav.uploads.keys()], [...dav.folders].filter((f) => /uploads\/./.test(f))]).toEqual([[], []]));
});

it("proves a file by Nextcloud's own hash, and does not claim proof elsewhere", async () => {
  const put = (o: Partial<DavOptions>) => writeStream(world(o).a, "a.jpg", stream(sampleBytes(100)), { sizeBytes: 100, contentType: "image/jpeg" });
  expect((await put({ hashes: true })).proven).toBe(true);
  expect((await put({})).proven).toBeNull();
});

it("shows a large file under its name only when it is whole", async () => {
  const { dav, a } = world();
  const seen: string[][] = [];
  const spy = new WebDavAdapter({ url: "https://dav.test/dav", username: "me", password: "app-pass" }, async (u, i) => {
    const res = await dav.fetchFn(u, i);
    seen.push([...dav.files.keys()]);
    return res;
  });
  const body = sampleBytes(17 * MIB);
  await writeStream(spy, "v/big.mp4", stream(body), { sizeBytes: body.byteLength, contentType: "video/mp4" });
  const before = seen.slice(0, seen.findIndex((f) => f.includes("v/big.mp4"))).flat();
  expect(before.every((f) => /\/\.pixelroll-upload-/.test(f))).toBe(true);
  expect(Buffer.compare(dav.files.get("v/big.mp4")!.body, body)).toBe(0);
  expect(await a.head("v/big.mp4")).toMatchObject({ sizeBytes: body.byteLength });
});

it.each([[507, "quota"], [401, "auth"], [503, "unavailable"]] as const)("stops a large upload the server refuses with %i, leaving nothing", async (status, code) => {
  const { dav, a } = world({ refuseStream: status });
  const e = await err(writeStream(a, "big.mp4", stream(sampleBytes(20 * MIB)), { sizeBytes: 20 * MIB, contentType: "video/mp4" }));
  expect(e?.code).toBe(code);
  expect(dav.files.size).toBe(0);
});

it("leaves nothing when the source ends early", async () => {
  const { dav, a } = world();
  expect((await err(writeStream(a, "big.mp4", stream(sampleBytes(17 * MIB)), { sizeBytes: 18 * MIB, contentType: "video/mp4" })))?.code).toBe("invalid");
  expect(dav.files.size).toBe(0);
});

it("does not follow a redirect with the password", async () => {
  const calls: string[] = [];
  const a = new WebDavAdapter({ url: "https://dav.test/wrong", username: "me", password: "app-pass" }, async (u, i) => {
    calls.push(`${new URL(u).pathname} ${i?.redirect}`);
    return new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
  });
  expect((await err(a.list()))?.code).toBe("invalid");
  expect(calls).toEqual(["/wrong/ manual"]);
});

it("makes each folder once", async () => {
  const { dav, a } = world();
  for (let i = 0; i < 3; i++) await a.put(`2026/12/${i}.jpg`, new Uint8Array(1), "image/jpeg");
  expect(dav.requests.filter((r) => r.startsWith("MKCOL"))).toEqual(["MKCOL /dav/pixelroll", "MKCOL /dav/pixelroll/2026", "MKCOL /dav/pixelroll/2026/12"]);
});

it("signs in with a name and password in any script", async () => {
  let sent = "";
  const a = new WebDavAdapter({ url: "https://dav.test/dav", username: "žofie", password: "pä:ss" }, async (_u, i) => ((sent = new Headers(i?.headers).get("authorization")!), new Response(null, { status: 404 })));
  await a.head("x");
  expect(Buffer.from(sent.slice(6), "base64").toString("utf8")).toBe("žofie:pä:ss");
});

it("takes 2 GB on a plain server and far more on Nextcloud, and the presets say so", async () => {
  const max = (base?: string) => world(base ? { base } : {}).a.resumable.maxBytes;
  expect(max()).toBe(2 * 1024 * MIB);
  expect(max("/remote.php/dav/files/me")).toBeGreaterThan(100 * 1024 * MIB);
  // ownCloud's own limit is learned when it is asked.
  for (const p of WEBDAV_PRESETS) {
    const chunks = p.endpoint?.includes("/remote.php/dav/files/") ?? false;
    expect([p.id, p.maxFileBytes]).toEqual([p.id, chunks ? undefined : 2 * 1024 * MIB]);
  }
  const { a } = world({ chunks: "refuse", base: "/remote.php/dav/files/me" });
  expect(await err(a.resumable.open("v.mp4", { sizeBytes: 3 * 1024 * MIB, contentType: "video/mp4" }))).toMatchObject({ status: 413 });
});

it("has a preset for each server in the plan, with everything its address needs", () => {
  expect(WEBDAV_PRESETS.map((p) => p.id)).toEqual(["nextcloud", "owncloud", "synology", "koofr", "other"]);
  for (const p of WEBDAV_PRESETS.filter((x) => x.endpoint)) {
    const used = [...p.endpoint!.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => k !== "username");
    expect(p.variables.map((v) => v.key)).toEqual(used);
  }
});
