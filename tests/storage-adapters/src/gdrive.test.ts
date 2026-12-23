import { DriveAdapter, writeStream } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeDrive } from "./fakes/drive";

const MIB = 1024 * 1024;
const FOLDER = "application/vnd.google-apps.folder";
const world = (scope: "app" | "full") => {
  const d = fakeDrive({ token: "t", scope });
  return { d, a: new DriveAdapter({ accessToken: "t", folderId: "ourfolder0001", access: scope }, d.fetchFn) };
};
const names = (es: { name: string }[]) => es.map((e) => e.name).sort();

describe("Google Drive with full access (fake)", () => {
  const { a, d } = world("full");
  it.each(conformanceChecks(a, { fetchFn: d.fetchFn }).map((c) => [c.name, c] as const))("%s", (_n, c) => c.run());
});

function household() {
  const w = world("full");
  const trips = w.d.add({ name: "Trips", mimeType: FOLDER });
  const italy = w.d.add({ name: "Italy", mimeType: FOLDER, parents: [trips.id] });
  w.d.add({ name: "rome.jpg", parents: [italy.id], body: new Uint8Array(3) });
  w.d.add({ name: "a/b.jpg", body: new Uint8Array(1) });
  w.d.add({ name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" });
  w.d.add({ name: "old.jpg", trashed: true });
  return { ...w, trips, italy };
}

it("lists the whole Drive under its folder paths, without Google documents or the trash", async () => {
  const { a } = household();
  await a.put("2026/12/ours.jpg", new Uint8Array(2), "image/jpeg");
  expect(names((await a.list()).entries)).toEqual(["2026/12/ours.jpg", "Trips/Italy/rome.jpg", "a_b.jpg"]);
  expect(names((await a.list({ prefix: "Trips/" })).entries)).toEqual(["Trips/Italy/rome.jpg"]);
});

it("with app access sees only its own files, in lists and in changes", async () => {
  const { d, a } = world("app");
  const { cursor } = await a.changes(null);
  d.add({ name: "private.jpg", body: new Uint8Array(1) });
  const s = await a.put("ours.jpg", new Uint8Array(2), "image/jpeg");
  expect(names((await a.list()).entries)).toEqual(["ours.jpg"]);
  expect(await a.changes(cursor)).toMatchObject({ changed: [{ path: s.path }], removed: [], more: false });
});

it("reports a file moved to the trash as removed", async () => {
  const { d, a } = world("app");
  const s = await a.put("x.jpg", new Uint8Array(2), "image/jpeg");
  const { cursor } = await a.changes(null);
  d.files.get(s.path)!.trashed = true;
  await d.fetchFn(`https://www.googleapis.com/upload/drive/v3/files/${s.path}?uploadType=media`, { method: "PATCH", headers: { authorization: "Bearer t" }, body: new Uint8Array(1) });
  expect((await a.changes(cursor)).removed).toEqual([{ path: s.path }]);
});

it("sends the rest again when Drive takes a chunk in part", async () => {
  const { d, a } = world("app");
  const body = sampleBytes(17 * MIB);
  d.takeOnly = 3 * MIB;
  const w = await writeStream(a, "big.mp4", new Blob([new Uint8Array(body)]).stream(), { sizeBytes: body.byteLength, contentType: "video/mp4" });
  expect(w.proven).toBe(true);
  expect(Buffer.compare(d.files.get(w.stored.path)!.body, body)).toBe(0);
});

it("puts and overwrites more than one request holds", async () => {
  const { d, a } = world("app");
  const s = await a.put("six.jpg", sampleBytes(6 * MIB), "image/jpeg");
  const next = sampleBytes(9 * MIB, 2);
  expect(await a.overwrite(s.path, next, "image/jpeg")).toMatchObject({ path: s.path, sizeBytes: 9 * MIB });
  expect([d.files.size, d.sessions.size]).toEqual([1, 0]);
  expect(Buffer.compare(d.files.get(s.path)!.body, next)).toBe(0);
});

it("does not send the access token to the session, and refuses one on another host", async () => {
  const { d } = world("app");
  const seen: boolean[] = [];
  const spy = new DriveAdapter({ accessToken: "t", folderId: "f" }, async (u, i) => (u.includes("upload_id") && seen.push(new Headers(i?.headers).has("authorization")), d.fetchFn(u, i)));
  await spy.put("six.jpg", sampleBytes(6 * MIB), "image/jpeg");
  expect(seen).toEqual([false]);
  const evil = new DriveAdapter({ accessToken: "t", folderId: "f" }, async () => new Response(null, { headers: { location: "https://evil.example/?upload_id=1" } }));
  await expect(evil.put("six.jpg", sampleBytes(6 * MIB), "image/jpeg")).rejects.toThrow(/no session/);
});

it("stops when the Drive is full, leaving nothing", async () => {
  const d = fakeDrive({ token: "t", limit: MIB });
  const a = new DriveAdapter({ accessToken: "t", folderId: "f" }, d.fetchFn);
  await expect(a.put("six.jpg", sampleBytes(6 * MIB), "image/jpeg")).rejects.toMatchObject({ code: "quota" });
  expect(d.files.size).toBe(0);
});

it("finds a key with what Drive's queries must escape, and not a longer one", async () => {
  const { a } = world("app");
  const key = "it's/a \\ b.jpg";
  const s = await a.put(key, sampleBytes(10, 1), "image/jpeg");
  await a.put(`${"x".repeat(96)}y`, sampleBytes(10, 1), "image/jpeg");
  expect((await a.find(key))?.path).toBe(s.path);
  expect(await a.find("x".repeat(96))).toBeNull();
});
