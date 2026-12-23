import { createHash } from "node:crypto";
import type { CameraFolder, PhotoUpload } from "@saas/contracts/photos";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { contextForTenant, fileIndex } from "@saas/photos-db";
import { sweepCameraFolders } from "@photos-worker/camera-folders";
import { folderName } from "@photos-worker/storage-names";
import { sweepUploads } from "@photos-worker/uploads";
import { errorCode, pass, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

// The side door for a phone's large videos (PXU-8): a cloud's own app copies them
// to a folder, and PixelRoll fetches them from there.

const MIB = 1024 * 1024;
const PART = 16 * MIB;
const sha1 = (b: Uint8Array) => createHash("sha1").update(b).digest("hex");
const small = sampleBytes(2 * PART + 99, 51);
const video = sampleBytes(96 * MIB, 52);

const object = (body: Uint8Array) => ({ body, etag: createHash("md5").update(body).digest("hex"), meta: {}, at: 1_790_000_000_000 });

afterEach(restoreGlobals);

async function world() {
  const w = await photosWorld();
  // One place for photos, and a phone's cloud that takes none.
  await w.connect();
  const cloud = await w.connect();
  await w.control.prepare("UPDATE storage_connection SET mode = 'ro' WHERE id = ?").bind(cloud.id).run();
  const root = "c2/";
  const at = Date.now() - 3_600_000;
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  /** The phone's app put a file there, and the file index has seen it. */
  const appears = async (name: string, body: Uint8Array, over: Record<string, unknown> = {}) => {
    w.s3.objects.set(`${root}${name}`, object(body));
    await fileIndex(w.env as never, ctx, cloud.id).save([{ ref: `${root}${name}`, name, sizeBytes: body.byteLength, checksum: `"${sha1(body).slice(0, 32)}"`, checksumKind: "etag", modifiedAt: at, ...over }], 1);
  };
  const add = (over: Record<string, unknown> = {}, actor?: string) =>
    w.photos("/camera-folders", { method: "POST", body: JSON.stringify({ connectionId: cloud.id, folder: "Pictures/Camera Roll", libraryId: w.libraryId, ...over }), headers: { "content-type": "application/json" }, ...(actor ? { actor } : {}) });
  const rows = async () => (await w.control.prepare("SELECT id, state, error, result_id FROM photos_upload ORDER BY created_at, id").all<{ id: string; state: string; error: string | null; result_id: string | null }>()).results;
  /** The clock goes on, and whatever is due runs. */
  const later = async (minutes = 11, rounds = 12) => {
    pass(minutes * 60_000);
    const n = await sweepCameraFolders(w.env as never);
    for (let i = 0; i < rounds && (await w.uploads.ring()); i++) pass(1);
    pass(61_000);
    await sweepUploads(w.env as never);
    return n;
  };
  return { ...w, cloud, appears, add, rows, later };
}

describe("a camera folder", () => {
  it("brings a video too large for the app into the library once, with its copies, and leaves the folder as it was", async () => {
    const w = await world();
    await w.appears("Pictures/Camera Roll/VID_1.mp4", video);
    await w.appears("Pictures/Camera Roll/2026/notes.zip", video);
    await w.appears("Pictures/Camera Roll/IMG_2.jpg", small.subarray(0, 1000));
    await w.appears("Pictures/Elsewhere/VID_3.mp4", video);
    const res = await w.add();
    expect(res.status).toBe(201);
    expect(((await res.json()) as { data: CameraFolder }).data).toMatchObject({ folder: "Pictures/Camera Roll", state: "on", reason: null, checkedAt: null });
    const before = [...w.s3.objects.keys()];
    expect(await w.later()).toBe(1);
    const [u] = await w.rows();
    expect(u).toMatchObject({ state: "done", error: null });
    const asset = await w.json<{ originalName: string; kind: string; copies: { verified: number } }>(`/assets/${u!.result_id}`);
    expect(asset).toMatchObject({ originalName: "VID_1.mp4", kind: "video", copies: { verified: 1 } });
    const original = new Uint8Array(await (await w.photos(`/assets/${u!.result_id}/original`)).arrayBuffer());
    expect(sha1(original)).toBe(sha1(video));
    // Its copy is with the library's photos; the folder is only read.
    expect(before.every((k) => w.s3.objects.has(k))).toBe(true);
    const [copy] = (await (w.env.DB_IDX_00 as D1Database).prepare("SELECT connection_id FROM photos_replica WHERE asset_id IS NOT NULL").all<{ connection_id: string }>()).results;
    expect(copy!.connection_id).not.toBe(w.cloud.id);
    // The app asks before it sends: this one is there.
    expect(await w.post(`/libraries/${w.libraryId}/assets:check`, { checksums: [sha1(video)] })).toEqual({ found: { [sha1(video)]: { assetId: u!.result_id, trashed: false } } });
    // Looked through again, today and later, it is not fetched again.
    for (const minutes of [11, 25 * 60, 25 * 60]) expect(await w.later(minutes, 1)).toBe(0);
    expect(await w.rows()).toHaveLength(1);
  }, 120_000);

  it("adds nothing when the library has the video, however it came", async () => {
    const w = await world();
    await w.appears("Pictures/Camera Roll/VID_1.mp4", video);
    await w.appears("Pictures/Camera Roll/VID_1 (copy).mp4", video);
    await w.add();
    expect(await w.later()).toBe(2);
    await w.later(2);
    const states = await w.rows();
    expect(states.map((u) => u.state)).toEqual(["done", "done"]);
    expect(new Set(states.map((u) => u.result_id)).size).toBe(1);
    expect(await (w.env.DB_IDX_00 as D1Database).prepare("SELECT count(*) AS n FROM photos_asset").first()).toEqual({ n: 1 });
    expect([...w.s3.objects.keys()].filter((k) => k.startsWith("c1/") && k.includes("ast_"))).toHaveLength(1);
  }, 120_000);

  it("goes on with the other files when one has no place to go, and fetches each once when two rounds run at once", async () => {
    const w = await world();
    await w.appears("Pictures/Camera Roll/A_huge.mp4", video, { sizeBytes: 400 * 1024 ** 3 });
    await w.appears("Pictures/Camera Roll/B.mp4", video);
    await w.add();
    pass(11 * 60_000);
    const both = await Promise.all([sweepCameraFolders(w.env as never), sweepCameraFolders(w.env as never)]);
    expect(both.sort()).toEqual([0, 1]);
    expect(await w.rows()).toHaveLength(1);
    await w.later(1);
    expect(await w.rows()).toMatchObject([{ state: "done" }]);
    // Asked again some hours later, and not every ten minutes.
    const asked = async () => (await (w.env.DB_IDX_00 as D1Database).prepare("SELECT at FROM photos_camera_file WHERE ref LIKE '%huge%'").first<{ at: number }>())!.at;
    const first = await asked();
    await w.later(11, 1);
    expect(await asked()).toBe(first);
    await w.later(7 * 60, 1);
    expect(await asked()).toBeGreaterThan(first);
  }, 120_000);

  it("is for owners and admins, and only while whoever set it up still is one", async () => {
    const w = await world();
    await w.share("usr_viewer", "editor");
    await w.share("usr_admin");
    expect(await errorCode(await w.add({}, "usr_viewer"))).toEqual([403, "forbidden"]);
    expect(await errorCode(await w.photos("/camera-folders", { actor: "usr_viewer" }))).toEqual([403, "forbidden"]);
    expect((await w.photos("/camera-folders", { actor: "usr_stranger" })).status).toBe(404);
    expect((await w.add({}, "usr_admin")).status).toBe(201);
    await w.appears("Pictures/Camera Roll/VID_1.mp4", video);
    await w.json(`/libraries/${w.libraryId}/members/usr_admin`, { method: "DELETE" });
    expect(await w.later(11, 0)).toBe(0);
    expect(await w.json<CameraFolder[]>("/camera-folders")).toMatchObject([{ state: "stopped", reason: "library_forbidden" }]);

    const [{ id }] = (await w.json<CameraFolder[]>("/camera-folders")) as [CameraFolder];
    expect((await w.photos(`/camera-folders/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await w.add()).status).toBe(201);
    const real = w.env.MEMBERSHIP_WORKER;
    w.env.MEMBERSHIP_WORKER = { fetch: async () => new Response(null, { status: 503 }) };
    expect(await w.later(11, 0)).toBe(0);
    w.env.MEMBERSHIP_WORKER = real;
    expect(await w.json<CameraFolder[]>("/camera-folders")).toMatchObject([{ state: "on" }]);
    expect(await w.rows()).toEqual([]);
  });

  it("refuses what is not a folder of this workspace", async () => {
    const w = await world();
    expect(await errorCode(await w.add({ connectionId: "con_00000000000000000000000000" }))).toEqual([404, "not_found"]);
    expect(await errorCode(await w.add({ libraryId: "lib_00000000000000000000000000" }))).toEqual([404, "not_found"]);
    expect(await errorCode(await w.add({ folder: "/" }))).toEqual([400, "validation_failed"]);
    expect((await w.add()).status).toBe(201);
    expect(await errorCode(await w.add({ folder: "/Pictures//Camera Roll/" }))).toEqual([409, "conflict"]);
  });

  it.each([
    ["/DCIM/Camera/", "DCIM/Camera/"],
    ["a/../b", null],
    ["", null],
    [".pixelroll/uploads", null],
    ["2026/ast_01MAH0G30MM3ZGWZ5QQXAE0QDK", null],
    [7, null],
  ])("%s as a folder", (v, out) => expect(folderName(v)).toBe(out));
});

describe("fetching a file from a connection", () => {
  const fetching = async (over: Record<string, unknown> = {}) => {
    const w = await world();
    await w.appears("VID.mov", small);
    const id = "ups_00000000000000000000000001";
    const at = `/v1/internal/tenants/${w.tenantId}/uploads/${id}`;
    const start = () => w.internal(at, { method: "POST", body: JSON.stringify({ assetId: "ast_00000000000000000000000001", key: "2026/12/ast_00000000000000000000000001.mov", sizeBytes: small.byteLength, contentType: "video/quicktime", source: { connectionId: w.cloud.id, ref: "c2/VID.mov" }, ...over }) });
    const status = async () => ((await (await w.internal(at)).json()) as { data: { phase: string; receivedBytes: number; error: { code: string } | null; file: { sha1: string } | null } }).data;
    return { ...w, at, start, status };
  };

  it("goes on after the source failed and after the object was put out of memory, and proves what it wrote", async () => {
    const w = await fetching();
    expect((await w.start()).status).toBe(201);
    const real = globalThis.fetch;
    let reads = 0;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      const range = new Headers(i?.headers).get("range");
      if (range && url.includes("VID.mov") && ++reads === 2) return new Response(null, { status: 500 });
      return real(url, i);
    }) as typeof fetch;
    await w.uploads.ring();
    expect(await w.status()).toMatchObject({ phase: "open", receivedBytes: PART });
    // Nobody else may send to it.
    expect(await errorCode(await w.internal(`${w.at}/content?offset=${PART}`, { method: "PUT", body: "x" }))).toEqual([409, "upload_fetches_itself"]);
    expect(await errorCode(await w.internal(`${w.at}/complete`, { method: "POST", body: "{}" }))).toEqual([409, "upload_fetches_itself"]);
    for (let i = 0; i < 5; i++) {
      w.uploads.restart();
      pass(61_000);
      await w.uploads.ring();
    }
    expect(await w.status()).toMatchObject({ phase: "stored", file: { sha1: sha1(small) } });
    // From where it was, not from the start.
    expect(reads).toBe(4);
  });

  it("keeps nothing of a file that was changed, or taken away, while it was read", async () => {
    for (const [change, code] of [
      [(w: Awaited<ReturnType<typeof fetching>>) => void w.s3.objects.set("c2/VID.mov", object(sampleBytes(small.byteLength, 77))), "source_changed"],
      [(w: Awaited<ReturnType<typeof fetching>>) => void w.s3.objects.delete("c2/VID.mov"), "source_gone"],
    ] as const) {
      const w = await fetching();
      await w.start();
      const real = globalThis.fetch;
      let reads = 0;
      globalThis.fetch = (async (url: string, i?: RequestInit) => {
        const res = await real(url, i);
        if (new Headers(i?.headers).get("range") && url.includes("VID.mov") && ++reads === 3) change(w);
        return res;
      }) as typeof fetch;
      for (let i = 0; i < 3; i++) (await w.uploads.ring(), pass(1));
      expect(await w.status()).toMatchObject({ phase: "failed", error: { code } });
      expect([...w.s3.objects.keys()].filter((k) => k.startsWith("c1/") && k.includes("ast_"))).toEqual([]);
      expect(w.s3.uploads.size).toBe(0);
    }
  });

  it("stops when it is given up in the middle, and leaves nothing", async () => {
    const w = await fetching();
    await w.start();
    const real = globalThis.fetch;
    let dropped: Promise<Response> | null = null;
    globalThis.fetch = (async (url: string, i?: RequestInit) => {
      if (new Headers(i?.headers).get("range") && url.includes("VID.mov")) dropped ??= w.internal(w.at, { method: "DELETE" });
      return real(url, i);
    }) as typeof fetch;
    await w.uploads.ring();
    expect((await dropped!).status).toBe(200);
    expect(await w.status()).toMatchObject({ phase: "failed", error: { code: "upload_cancelled" } });
    expect(w.s3.uploads.size).toBe(0);
  });

  it("reads from no other workspace's connection", async () => {
    const w = await fetching({ source: { connectionId: "con_0123456789ABCDEFGHJKMNPQRS", ref: "x" } });
    await w.start();
    for (let i = 0; i < 14; i++) (await w.uploads.ring(), pass(7 * 3_600_000));
    expect(await w.status().catch(() => ({ phase: "gone" }))).not.toMatchObject({ phase: "stored" });
    expect([...w.s3.objects.keys()].filter((k) => k.includes("ast_"))).toEqual([]);
  });
});

it("tells the app where a large video can go instead", async () => {
  const w = await world();
  const res = await w.photos(`/libraries/${w.libraryId}/assets`, { method: "POST", headers: { "content-type": "video/mp4", "content-length": String(200 * MIB) }, body: "x" });
  expect(res.status).toBe(413);
  expect(((await res.json()) as { error: { message: string } }).error.message).toContain("camera folder");
  expect(await w.json<PhotoUpload[]>("/uploads")).toEqual([]);
});
