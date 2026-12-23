import { createPCloudFolder, PCloudAdapter, writeStream, type AdapterError } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakePCloud } from "./fakes/pcloud";

const HOST = "api.pcloud.com";
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: AdapterError) => e.code);
const world = (access: "app" | "full" = "app", quota?: number) => {
  const d = fakePCloud({ tokens: ["ana", "bo"], ...(quota ? { quota } : {}) });
  const of = (token: string) => new PCloudAdapter({ accessToken: token, host: HOST, folderId: String(d.add(token, "PixelRoll", 0)), access }, d.fetchFn);
  return { d, of, a: of("ana") };
};

describe.each(["app", "full"] as const)("pCloud with %s access (fake)", (access) => {
  const { d, a } = world(access);
  const denied = new PCloudAdapter({ accessToken: "nobody", host: HOST, folderId: "101", access }, d.fetchFn);
  it.each(conformanceChecks(a, { denied }).map((c) => [c.name, c] as const))("%s", (_t, c) => c.run());
  it("left no file behind", () => expect(d.files("ana")).toEqual([]));
});

it("never acts on the account that used the connection before", async () => {
  const { d, of } = world();
  const [ana, bo] = [of("ana"), of("bo")];
  const hers = await ana.put("a.jpg", sampleBytes(10, 1), "image/jpeg");
  await bo.put("b.jpg", sampleBytes(20, 2), "image/jpeg");
  const s = await ana.startUpload("big.mov", { sizeBytes: 5, contentType: "video/mp4" });
  await s.write(sampleBytes(5, 3));
  // While hers is on its way, he uses the same connection.
  expect(await bo.head(hers.path)).toBeNull();
  await s.complete();
  expect((await bo.list()).entries.map((e) => e.name)).toEqual(["b.jpg"]);
  expect([d.files("ana"), d.files("bo")]).toEqual([["/PixelRoll/a.jpg", "/PixelRoll/big.mov"], ["/PixelRoll/b.jpg"]]);
  expect((await bo.quota())?.usedBytes).toBe(20);
});

it("streams a large file in one request, after its parameters", async () => {
  const { d, a } = world();
  const body = sampleBytes(20 * 1024 * 1024 + 7, 1);
  const w = await writeStream(a, "2026/big.mov", new Response(body as BodyInit).body as ReadableStream<Uint8Array>, { sizeBytes: body.byteLength, contentType: "video/quicktime" });
  expect(w).toMatchObject({ proven: true, stored: { sizeBytes: body.byteLength, checksumKind: "sha1" } });
  expect(Buffer.from(d.bytes("ana", "/PixelRoll/2026/big.mov")!).equals(Buffer.from(body))).toBe(true);
});

it("lists the whole pCloud with full access, naming its own files from its folder", async () => {
  const { d, a } = world("full");
  const trips = d.add("ana", "Trips", 0);
  d.add("ana", "rome.jpg", d.add("ana", "Italy", trips), new Uint8Array(3));
  await a.put("2026/ours.jpg", new Uint8Array(2), "image/jpeg");
  const names: string[] = [];
  let cursor: string | null = null;
  do {
    const p = await a.list({ cursor, limit: 1 });
    names.push(...p.entries.map((e) => e.name));
    cursor = p.cursor;
  } while (cursor);
  expect(names.sort()).toEqual(["2026/ours.jpg", "Trips/Italy/rome.jpg"]);
});

it("tells a full pCloud, a name it cannot take and a lost sign-in apart", async () => {
  const { a, d } = world("app", 100);
  expect(await codeOf(a.put("a.bin", sampleBytes(200, 1), "x/y"))).toBe("quota");
  expect(await codeOf(a.put('say "hi".jpg', sampleBytes(1, 1), "x/y"))).toBe("invalid");
  expect(await codeOf(new PCloudAdapter({ accessToken: "nobody", host: HOST, folderId: "1" }, d.fetchFn).list())).toBe("auth");
  // Told early, in the middle of a stream.
  const s = await a.startUpload("b.bin", { sizeBytes: 200, contentType: "x/y" });
  await s.write(sampleBytes(200, 1));
  expect(await codeOf(s.complete())).toBe("quota");
  await s.abort();
});

it("sends its token to pCloud's API servers only", async () => {
  for (const host of ["evil.example", "api.pcloud.com.evil.example", "c63.pcloud.com", ""]) expect(() => new PCloudAdapter({ accessToken: "t", host, folderId: "1" })).toThrow(/not a pCloud API server/);
  await expect(createPCloudFolder("t", "evil.example", "PixelRoll", async () => new Response())).rejects.toThrow(/not a pCloud API server/);
  const eu = fakePCloud({ tokens: ["t"], host: "eapi.pcloud.com" });
  const id = await createPCloudFolder("t", "eapi.pcloud.com", "PixelRoll", eu.fetchFn);
  expect(await createPCloudFolder("t", "eapi.pcloud.com", "PixelRoll", eu.fetchFn)).toBe(id);
});

it("follows a download link to pCloud only", async () => {
  const { d, a } = world();
  const s = await a.put("a.jpg", sampleBytes(3, 1), "image/jpeg");
  const evil = new PCloudAdapter({ accessToken: "ana", host: HOST, folderId: "1" }, async (u, i) => (u.endsWith("/getfilelink") ? Response.json({ result: 0, hosts: ["evil.example"], path: "/x" }) : d.fetchFn(u, i)));
  await expect(evil.get(s.path)).rejects.toThrow(/no address/);
});
