import { BoxAdapter, createBoxFolder, writeStream, type AdapterError } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeBox } from "./fakes/box";

const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: AdapterError) => e.code);
const world = (access: "app" | "full" = "app", total?: number) => {
  const d = fakeBox({ token: "t", ...(total ? { total } : {}) });
  const folderId = d.add("PixelRoll", "0");
  return { d, folderId, a: new BoxAdapter({ accessToken: "t", folderId, access }, d.fetchFn) };
};
const all = async (a: BoxAdapter, limit?: number) => {
  const names: string[] = [];
  let cursor: string | null = null;
  do {
    const p = await a.list({ cursor, ...(limit ? { limit } : {}) });
    names.push(...p.entries.map((e) => e.name));
    cursor = p.cursor;
  } while (cursor);
  return names.sort();
};

describe.each(["app", "full"] as const)("Box with %s access (fake)", (access) => {
  const { d, a, folderId } = world(access);
  const denied = new BoxAdapter({ accessToken: "bad", folderId, access }, d.fetchFn);
  it.each(conformanceChecks(a, { denied }).map((c) => [c.name, c] as const))("%s", (_t, c) => c.run());
  it("left no file or session behind", () => expect([d.files(), d.sessions.size]).toEqual([[], 0]));
});

it("sends a large file through a session, each part and the whole with its digest, and waits for Box to finish", async () => {
  const { d, a } = world();
  const body = sampleBytes(21_000_000, 1);
  const w = await writeStream(a, "2026/big.mov", new Response(body as BodyInit).body as ReadableStream<Uint8Array>, { sizeBytes: body.byteLength, contentType: "video/quicktime" });
  expect(w).toMatchObject({ proven: true, stored: { sizeBytes: body.byteLength, checksumKind: "sha1" } });
  expect(Buffer.from(d.items.get(w.stored.path)!.body).equals(Buffer.from(body))).toBe(true);
  // Again under the same key: a new version of the same file.
  const again = await a.startUpload("2026/big.mov", { sizeBytes: body.byteLength, contentType: "video/quicktime" });
  for (let at = 0; at < body.byteLength; at += again.partBytes) await again.write(body.subarray(at, at + again.partBytes));
  expect((await again.complete()).path).toBe(w.stored.path);
  expect([d.files(), d.sessions.size]).toEqual([["/PixelRoll/2026/big.mov"], 0]);
});

it("lists the whole Box with full access, naming its own files from its folder", async () => {
  const { d, a } = world("full");
  const trips = d.add("Trips", "0");
  d.add("rome.jpg", d.add("Italy", trips), new Uint8Array(3));
  for (let i = 0; i < 5; i++) d.add(`${i}.jpg`, trips, new Uint8Array(1));
  await a.put("2026/ours.jpg", new Uint8Array(2), "image/jpeg");
  const want = ["2026/ours.jpg", ...[0, 1, 2, 3, 4].map((i) => `Trips/${i}.jpg`), "Trips/Italy/rome.jpg"];
  expect(await all(a)).toEqual(want);
  expect(await all(a, 2)).toEqual(want);
  expect(await all(new BoxAdapter({ accessToken: "t", folderId: [...d.items.values()].find((i) => i.name === "PixelRoll")!.id }, d.fetchFn))).toEqual(["2026/ours.jpg"]);
});

it("takes a name in another case for the same one, as Box does", async () => {
  const { a } = world();
  const s = await a.put("Trips/A.jpg", sampleBytes(5, 1), "image/jpeg");
  // A new adapter, which has to look the folder up.
  const { d, folderId } = world();
  const b = new BoxAdapter({ accessToken: "t", folderId }, d.fetchFn);
  expect((await a.find("trips/a.JPG"))?.path).toBe(s.path);
  expect(await b.find("trips/a.JPG")).toBeNull();
});

it("tells a full Box, a bad name and a lost sign-in apart", async () => {
  const { a, d, folderId } = world("app", 100);
  expect(await codeOf(a.put("a.bin", sampleBytes(200, 1), "x/y"))).toBe("quota");
  expect(await codeOf(a.put("b\\c.bin", sampleBytes(1, 1), "x/y"))).toBe("invalid");
  expect(await codeOf(new BoxAdapter({ accessToken: "bad", folderId }, d.fetchFn).list())).toBe("auth");
  expect(await a.quota()).toEqual({ usedBytes: 0, totalBytes: 100 });
  expect((await world().a.quota())?.totalBytes).toBeNull();
});

it("sends its token to Box only", async () => {
  const { d, folderId } = world();
  const elsewhere = new BoxAdapter({ accessToken: "t", folderId }, async (u, i) => {
    const res = await d.fetchFn(u, i);
    return u.endsWith("upload_sessions") ? Response.json({ part_size: 8, session_endpoints: { upload_part: "https://box.com.evil.test/p", commit: "https://evil.test/c", abort: "https://evil.test/a" } }, { status: 201 }) : res;
  });
  const s = await elsewhere.startUpload("a.mov", { sizeBytes: 21_000_000, contentType: "video/mp4" });
  await expect((async () => s.write(new Uint8Array(8)))()).rejects.toThrow(/not a Box address/);
});

it("finds PixelRoll's folder again when it is connected again", async () => {
  const { d, folderId } = world();
  expect(await createBoxFolder("t", "PixelRoll", d.fetchFn)).toBe(folderId);
  expect(await createBoxFolder("t", "Other", d.fetchFn)).not.toBe(folderId);
});
