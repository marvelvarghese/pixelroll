import { OneDriveAdapter, writeStream, type AdapterError } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeOneDrive } from "./fakes/onedrive";

const MIB = 1024 * 1024;
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: AdapterError) => e.code);
const world = (access: "app" | "full" = "app", total?: number) => {
  const d = fakeOneDrive({ token: "t", access, ...(total ? { total } : {}) });
  return { d, a: new OneDriveAdapter({ accessToken: "t", access }, d.fetchFn) };
};

describe.each(["app", "full"] as const)("OneDrive with %s access (fake)", (access) => {
  const { d, a } = world(access);
  const denied = new OneDriveAdapter({ accessToken: "bad", access }, d.fetchFn);
  it.each(conformanceChecks(a, { denied, fetchFn: d.fetchFn }).map((c) => [c.name, c] as const))("%s", (_t, c) => c.run());
  it("left no file or session behind", () => expect([d.files(), d.sessions.size]).toEqual([[], 0]));
});

it("lists the whole drive with full access, naming its own files from its folder", async () => {
  const { d, a } = world("full");
  const trips = d.add("Trips", "ROOT");
  const italy = d.add("Italy", trips);
  d.add("rome.jpg", italy, new Uint8Array(3));
  await a.put("2026/12/ours.jpg", new Uint8Array(2), "image/jpeg");
  const names: string[] = [];
  let cursor: string | null = null;
  do {
    const p = await a.list({ cursor });
    names.push(...p.entries.map((e) => e.name));
    cursor = p.cursor;
  } while (cursor);
  expect(names.sort()).toEqual(["2026/12/ours.jpg", "Trips/Italy/rome.jpg"]);
});

it("names changed files by their folder, looking each folder up once", async () => {
  const { d, a } = world("full");
  const trips = d.add("Trips", "ROOT");
  const { cursor } = await a.changes(null);
  for (let i = 0; i < 5; i++) d.add(`${i}.jpg`, trips, new Uint8Array(1));
  let lookups = 0;
  const b = new OneDriveAdapter({ accessToken: "t", access: "full" }, async (u, i) => (u.includes(`/items/${encodeURIComponent(trips)}?`) && lookups++, d.fetchFn(u, i)));
  expect((await b.changes(cursor)).changed.map((e) => e.name)).toEqual([0, 1, 2, 3, 4].map((i) => `Trips/${i}.jpg`));
  expect(lookups).toBe(1);
});

it("reports every file of a removed folder", async () => {
  const { d, a } = world();
  const s = await a.put("trip/a.jpg", new Uint8Array(1), "image/jpeg");
  const { cursor } = await a.changes(null);
  d.remove(d.items.get(s.path)!.parent!);
  expect((await a.changes(cursor)).removed).toContainEqual({ path: s.path });
});

it("says when a cursor is no longer known, and sends its token nowhere else", async () => {
  const { d, a } = world();
  const { cursor } = await a.changes(null);
  d.expireCursors();
  expect(await codeOf(a.changes(cursor))).toBe("cursor_expired");
  expect(await codeOf(a.changes("https://evil.example/v1.0/delta"))).toBe("invalid");
  expect(await codeOf(a.list({ cursor: btoa(JSON.stringify({ next: "https://evil.example/", at: "", todo: [] })) }))).toBe("invalid");
  expect(await codeOf(a.list({ cursor: "not a cursor" }))).toBe("invalid");
});

it("proves a large file by its quickXorHash, and replaces a large one in place", async () => {
  const { d, a } = world();
  const body = sampleBytes(23 * MIB);
  const w = await writeStream(a, "big.mp4", new Blob([new Uint8Array(body)]).stream(), { sizeBytes: body.byteLength, contentType: "video/mp4" });
  expect(w.proven).toBe(true);
  const next = sampleBytes(12 * MIB, 2);
  expect((await a.overwrite(w.stored.path, next, "video/mp4")).path).toBe(w.stored.path);
  expect(Buffer.compare(d.items.get(w.stored.path)!.body!, next)).toBe(0);
});

it("leaves nothing when the drive is full", async () => {
  const { d, a } = world("app", MIB);
  expect(await codeOf(a.put("x.jpg", sampleBytes(2 * MIB), "image/jpeg"))).toBe("quota");
  expect(await codeOf(a.put("y.jpg", sampleBytes(12 * MIB), "image/jpeg"))).toBe("quota");
  expect([d.files(), d.sessions.size]).toEqual([[], 0]);
});

it.each([
  [401, "InvalidAuthenticationToken", "auth"],
  [403, "accessDenied", "scope"],
  [403, "quotaLimitReached", "quota"],
  [429, "activityLimitReached", "throttled"],
  [503, "serviceNotAvailable", "throttled"],
  [509, "", "throttled"],
  [423, "resourceLocked", "conflict"],
  [500, "generalException", "unavailable"],
] as const)("%i %s is %s", async (status, code, want) => {
  const a = new OneDriveAdapter({ accessToken: "t" }, async () => Response.json({ error: { code } }, { status, headers: { "retry-after": "3" } }));
  const err = (await a.put("a", new Uint8Array(1), "text/plain").catch((e: unknown) => e)) as AdapterError;
  expect([err.code, err.retryAfterMs]).toEqual([want, 3000]);
});
