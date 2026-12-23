import { DropboxAdapter, headerJson, writeStream, type AdapterError } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeDropbox } from "./fakes/dropbox";

const MIB = 1024 * 1024;
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: AdapterError) => e.code);

describe.each([
  ["an App folder app", { access: "app" as const }],
  ["full access, writing to its own folder", { access: "full" as const, root: "PixelRoll" }],
])("Dropbox with %s (fake)", (_n, cfg) => {
  const d = fakeDropbox({ token: "good" });
  const a = new DropboxAdapter({ accessToken: "good", ...cfg }, d.fetchFn);
  const denied = new DropboxAdapter({ accessToken: "bad", ...cfg }, d.fetchFn);
  it.each(conformanceChecks(a, { denied }).map((c) => [c.name, c] as const))("%s", (_t, c) => c.run());
  it("left nothing behind", () => expect(d.files.size).toBe(0));
});

it("lists everything with full access, naming its own files from its folder", async () => {
  const d = fakeDropbox({ token: "t" });
  const person = new DropboxAdapter({ accessToken: "t" }, d.fetchFn);
  await person.put("Camera Uploads/Été.jpg", new Uint8Array(3), "image/jpeg");
  const a = new DropboxAdapter({ accessToken: "t", access: "full", root: "PixelRoll" }, d.fetchFn);
  await a.put("2026/12/ours.jpg", new Uint8Array(2), "image/jpeg");
  expect((await a.list()).entries.map((e) => [e.name, e.path]).sort()).toEqual([
    ["2026/12/ours.jpg", "/pixelroll/2026/12/ours.jpg"],
    ["Camera Uploads/Été.jpg", "/camera uploads/été.jpg"],
  ]);
});

it("reports a removed folder as everything under it", async () => {
  const d = fakeDropbox({ token: "t" });
  const a = new DropboxAdapter({ accessToken: "t" }, d.fetchFn);
  await a.put("trip/a.jpg", new Uint8Array(1), "image/jpeg");
  const { cursor } = await a.changes(null);
  d.removeFolder("/trip");
  expect((await a.changes(cursor)).removed).toEqual([{ path: "/trip" }, { pathPrefix: "/trip/" }]);
});

it("does not lose a file that was removed and written again", async () => {
  const d = fakeDropbox({ token: "t" });
  const a = new DropboxAdapter({ accessToken: "t" }, d.fetchFn);
  const s = await a.put("a.jpg", new Uint8Array(1), "image/jpeg");
  const { cursor } = await a.changes(null);
  await a.delete(s.path);
  await a.put("a.jpg", new Uint8Array(2), "image/jpeg");
  const page = await a.changes(cursor);
  expect(page.changed.map((e) => e.path)).toEqual(["/a.jpg"]);
  expect(page.removed).not.toContainEqual({ path: "/a.jpg" });
});

it("says when a cursor is no longer known", async () => {
  const d = fakeDropbox({ token: "t" });
  const a = new DropboxAdapter({ accessToken: "t" }, d.fetchFn);
  const { cursor } = await a.changes(null);
  d.resetCursors();
  expect(await codeOf(a.changes(cursor))).toBe("cursor_expired");
});

it("proves a large file by its content_hash", async () => {
  const d = fakeDropbox({ token: "t" });
  const a = new DropboxAdapter({ accessToken: "t" }, d.fetchFn);
  const body = sampleBytes(17 * MIB);
  const w = await writeStream(a, "big.mp4", new Blob([new Uint8Array(body)]).stream(), { sizeBytes: body.byteLength, contentType: "video/mp4" });
  expect(w.proven).toBe(true);
  expect(Buffer.compare(d.files.get("/big.mp4")!.body, body)).toBe(0);
});

it("reads a team's shared quota", async () => {
  expect(await new DropboxAdapter({ accessToken: "t" }, fakeDropbox({ token: "t", team: true }).fetchFn).quota()).toEqual({ usedBytes: 5000, totalBytes: 9000 });
});

it("writes any path into a header as ASCII", () => {
  const s = headerJson({ path: "/写真/é\u007f😀.jpg" });
  expect(s).toMatch(/^[\x20-\x7e]+$/);
  expect(JSON.parse(s)).toEqual({ path: "/写真/é\u007f😀.jpg" });
});

it.each([
  [401, "missing_scope/files.content.write/", "scope"],
  [401, "expired_access_token/", "auth"],
  [409, "path/insufficient_space/", "quota"],
  [409, "path/too_many_write_operations/", "throttled"],
  [409, "path/disallowed_name/", "invalid"],
  [409, "path/conflict/folder/", "conflict"],
  [429, "too_many_requests/", "throttled"],
  [500, "", "unavailable"],
] as const)("%i %s is %s", async (status, summary, code) => {
  const a = new DropboxAdapter({ accessToken: "t" }, async () => Response.json({ error_summary: summary }, { status }));
  expect(await codeOf(a.put("a", new Uint8Array(1), "text/plain"))).toBe(code);
});
