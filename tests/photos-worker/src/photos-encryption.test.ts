import type { PhotoAsset, PhotosLibrary, SharedLink } from "@saas/contracts/photos";
import type { StoragePool } from "@saas/contracts/placement";
import { decryptFile, newFileId, newLibraryKey, openMetadata, openWithPassphrase, openWithRecoveryKey, PixelRoll, encryptFile, type LibraryKey } from "@saas/sdk";
import { route } from "@photos-worker/router";
import { route as immich } from "@immich-gateway-worker/router";
import { data, errorCode, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const WORDS = "correct horse battery staple";
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode("a private photo of a birthday"), 0xff, 0xd9]);
const photo = (n = 0) => new Blob([Uint8Array.from([...JPEG, n])], { type: "image/jpeg" });
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

/** A workspace with two buckets, and people with the real SDK against the real Worker. */
async function world() {
  const w = await placementWorld();
  const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
  const sent: { url: string; body: string; headers: string }[] = [];
  const sdk = (who = "usr_owner") =>
    new PixelRoll({
      baseUrl: "https://api.test",
      auth: { kind: "bearer", token: "sps_ses_x" },
      fetch: (async (u: string, i: RequestInit) => {
        const r = new Request(u, i);
        sent.push({ url: u, body: text(new Uint8Array(await r.clone().arrayBuffer())), headers: JSON.stringify([...r.headers]) });
        r.headers.set("x-actor-subject-id", who);
        return route(r, w.env as never);
      }) as unknown as typeof fetch,
    }).photos;
  const mine = sdk();
  /** An encrypted library of the owner's, and its key. */
  const library = async (): Promise<{ key: LibraryKey; lib: PhotosLibrary }> => {
    const key = await newLibraryKey();
    return { key, lib: await mine.createLibrary(ORG, { name: "Private", encryption: await key.wrap(WORDS) }) };
  };
  const everything = () => [...w.buckets.values()].flatMap((b) => [...b.objects.values()].map((o) => text(o.body)));
  return { ...w, cons, sent, sdk, mine, library, everything };
}
const still = (part: "thumbnail" | "preview") => ({ part, image: new Blob([`${part} of the birthday`], { type: "image/webp" }), width: 250, height: 200 });

describe("an encrypted library", () => {
  it("nothing its people did not mean to show leaves the app: not in a request, a file or a row", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    expect(lib).toMatchObject({ name: "Private", role: "owner", encryption: { keyId: key.keyId } });
    const up = await w.mine.uploadEncrypted(ORG, lib.id, key, photo(), { filename: "Birthday.jpg", takenAt: "2026-05-01T10:00:00.000Z", width: 4000, height: 3000, details: { gps: { lat: 10.5 }, make: "Canon" }, stills: [still("thumbnail"), still("preview")] });
    expect(up.duplicate).toBe(false);
    await w.settle();
    // Two copies of three files, and what they are is not to be seen.
    expect(w.on("a")).toHaveLength(3);
    expect(w.on("a").every((k) => k.endsWith(".pxe"))).toBe(true);
    expect(w.on("b")).toHaveLength(3);
    const raw = Buffer.from((key as unknown as { raw: Uint8Array }).raw);
    const rows = JSON.stringify(await Promise.all(["photos_asset", "photos_asset_encryption", "photos_replica", "photos_asset_folder", "photos_change", "photos_asset_media"].map((t) => w.rows(`SELECT * FROM ${t}`))));
    const kept = JSON.stringify(await (w.env.DB_CONTROL as D1Database).prepare("SELECT * FROM photos_library_encryption").all());
    const seen = [...w.everything(), ...w.sent.map((s) => s.url + s.body + s.headers + (/x-pixelroll-encryption","([^"]+)/.exec(s.headers.replace(/\\"/g, '"'))?.[1] ?? "").replace(/^(.+)$/, (h) => atob(h.replace(/-/g, "+").replace(/_/g, "/")))), rows, kept];
    for (const secret of ["birthday", "Birthday", "Canon", "gps", "image/jpeg", WORDS, raw.toString("base64"), raw.toString("hex"), raw.toString("latin1")]) expect(seen.filter((s) => s.includes(secret))).toEqual([]);

    const asset = await w.mine.asset(ORG, up.asset.id);
    expect(asset).toMatchObject({ originalName: null, mime: "application/octet-stream", kind: "image", width: 4000, height: 3000, takenAt: "2026-05-01T10:00:00.000Z", thumbnail: "ready", copies: { verified: 2, wanted: 2 }, encrypted: { keyId: key.keyId, plainBytes: JPEG.byteLength + 1 } });
    // The people who have the key see all of it.
    expect(await w.mine.encryptedFile(ORG, key, asset, "original")).toEqual(new Uint8Array(await photo().arrayBuffer()));
    expect(text(await w.mine.encryptedFile(ORG, key, asset, "thumbnail"))).toBe("thumbnail of the birthday");
    expect(await openMetadata(key, asset.encrypted!.fileId, asset.encrypted!.metadata!)).toEqual({ name: "Birthday.jpg", mime: "image/jpeg", gps: { lat: 10.5 }, make: "Canon" });
    expect(w.queue).toEqual([]);
    expect((await w.mine.timeline(ORG)).map((b) => b.bucket)).toEqual(["2026-05"]);
  });

  it("is opened on another device with the passphrase, or with the recovery key when that is forgotten", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const kit = await key.recoveryKey();
    const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    // Another device: it has only what the server gives.
    const phone = w.sdk();
    const kept = await phone.libraryEncryption(ORG, lib.id);
    expect(await phone.encryptedFile(ORG, await openWithPassphrase(kept, WORDS), asset, "original")).toHaveLength(JPEG.byteLength + 1);
    await expect(openWithPassphrase(kept, "what was it again?")).rejects.toMatchObject({ code: "wrong_key" });
    // Forgotten: the printed key opens it, and gives it a new passphrase.
    const back = await openWithRecoveryKey(kit, kept);
    await phone.setLibraryEncryption(ORG, lib.id, await back.wrap("a new set of better words"));
    const now = await phone.libraryEncryption(ORG, lib.id);
    expect(await phone.encryptedFile(ORG, await openWithPassphrase(now, "a new set of better words"), asset, "original")).toHaveLength(JPEG.byteLength + 1);
    await expect(openWithPassphrase(now, WORDS)).rejects.toMatchObject({ code: "wrong_key" });
    // And with the recovery key alone, from a file as it is on the storage.
    const file = [...w.buckets.get("a.test")!.objects].find(([k]) => k.endsWith(`${asset.id}.pxe`))![1].body;
    expect(await decryptFile(await openWithRecoveryKey(kit), file)).toEqual(new Uint8Array(await photo().arrayBuffer()));
  });

  it("knows a photo it has already", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const first = await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    const again = await w.mine.uploadEncrypted(ORG, lib.id, key, photo(), { stills: [still("thumbnail")] });
    expect([again.duplicate, again.asset.id]).toEqual([true, first.asset.id]);
    expect((await w.mine.uploadEncrypted(ORG, lib.id, key, photo(1))).duplicate).toBe(false);
  });
});

describe("what the server refuses", () => {
  it("a file that is not encrypted, or not with this library's key: nothing of it is stored", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const other = await newLibraryKey();
    await expect(w.mine.upload(ORG, lib.id, photo(), { filename: "Birthday.jpg" })).rejects.toMatchObject({ code: "encryption_required" });
    await expect(w.mine.uploadEncrypted(ORG, lib.id, other, photo())).rejects.toMatchObject({ code: "encryption_required" });
    const fileId = newFileId();
    const sealed = await encryptFile(key, fileId, "original", photo());
    const about = { keyId: key.keyId, fileId, plainBytes: JPEG.byteLength + 1, kind: "image", duplicateTag: "0".repeat(40) };
    const send = (body: Uint8Array, over: Record<string, unknown> = {}) =>
      w.photos(`/libraries/${lib.id}/assets`, { method: "POST", body: body as never, headers: { "content-type": "application/octet-stream", "x-pixelroll-encryption": btoa(JSON.stringify({ ...about, ...over })) } });
    const cases: [Uint8Array, Record<string, unknown>?][] = [
      [new Uint8Array(await photo().arrayBuffer())],
      [new Uint8Array(Buffer.concat([sealed.slice(0, 41), Buffer.from(await photo().arrayBuffer())]))],
      [sealed, { plainBytes: 5 }],
      [sealed, { fileId: newFileId() }],
      [sealed, { duplicateTag: "Birthday.jpg" }],
      [sealed, { metadata: btoa('{"name":"Birthday.jpg"}') }],
      [sealed, { kind: "cat" }],
      [await encryptFile(key, fileId, "thumbnail", photo())],
    ];
    for (const [body, over] of cases) expect(await errorCode(await send(body, over))).toEqual([400, "encryption_required"]);
    expect(await errorCode(await w.photos(`/libraries/${lib.id}/assets`, { method: "POST", body: sealed as never, headers: { "x-pixelroll-encryption": "?" } }))).toEqual([400, "encryption_required"]);
    expect(w.on("a")).toEqual([]);
    expect(await w.rows("SELECT id FROM photos_asset")).toEqual([]);
    expect((await send(sealed)).status).toBe(201);
    // Nor an encrypted one where nobody could read it.
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/assets`, { method: "POST", body: sealed as never, headers: { "x-pixelroll-encryption": btoa(JSON.stringify(about)) } }))).toEqual([400, "validation_failed"]);
  });

  it("a key or a passphrase sent by mistake, and one that is wrapped too weakly", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const kept = await key.wrap(WORDS);
    const put = (body: unknown) => w.photos(`/libraries/${lib.id}/encryption`, { method: "PUT", body: JSON.stringify(body) });
    const raw = Buffer.from((key as unknown as { raw: Uint8Array }).raw).toString("base64");
    for (const bad of [{ ...kept, passphrase: WORDS }, { ...kept, key: raw }, { ...kept, wrappedKey: raw }, { ...kept, kdf: { ...kept.kdf, iterations: 1000 } }, { ...kept, kdf: { ...kept.kdf, passphrase: WORDS } }, { ...kept, kdf: { ...kept.kdf, salt: "AAAA" } }, { ...kept, keyCheck: "x" }, {}, null]) {
      const res = await put(bad);
      const said = await res.clone().text();
      expect([await errorCode(res), said.includes(WORDS), said.includes(raw)]).toEqual([[400, "validation_failed"], false, false]);
    }
    expect((await put(kept)).status).toBe(200);
    // Another key would lock every photo that is there.
    expect(await errorCode(await put(await (await newLibraryKey()).wrap(WORDS)))).toEqual([409, "conflict"]);
  });

  it("to encrypt a library that has photos: they would stay readable on the storage", async () => {
    const w = await world();
    const id = await w.photo();
    const e = await (await newLibraryKey()).wrap(WORDS);
    const put = (lib: string, actor?: string) => w.photos(`/libraries/${lib}/encryption`, { method: "PUT", body: JSON.stringify(e), ...(actor ? { actor } : {}) });
    expect(await errorCode(await put(w.libraryId))).toEqual([409, "library_not_empty"]);
    expect((await w.json<{ libraries: PhotosLibrary[] }>("/tenants/current")).libraries[0]!.encryption).toBeNull();
    await w.post("/assets:trash", { assetIds: [id] });
    expect(await errorCode(await put(w.libraryId))).toEqual([409, "library_not_empty"]);
    await w.post("/assets:delete", { assetIds: [id] });
    await w.share("usr_admin");
    expect(await errorCode(await put(w.libraryId, "usr_admin"))).toEqual([403, "library_forbidden"]);
    expect((await put(w.libraryId)).status).toBe(201);
  });

  it("a photo that was on its way when the library became encrypted, whichever comes first", async () => {
    for (let at = 1; at <= 14; at++) {
      const w = await world();
      const e = await (await newLibraryKey()).wrap(WORDS);
      let n = 0;
      let encrypted: Response | undefined;
      const db = w.env.DB_IDX_00 as D1Database;
      // In the middle of the upload, at each of its steps in turn.
      const step = async () => {
        if (++n === at) {
          w.env.DB_IDX_00 = db;
          encrypted = await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify(e) });
        }
      };
      w.hook.before = async (_h, method) => {
        if (method === "PUT") await step();
      };
      w.env.DB_IDX_00 = { prepare: (q: string) => db.prepare(q), batch: async (s: D1PreparedStatement[]) => (await step(), db.batch(s)) } as unknown as D1Database;
      const up = await w.upload(new Uint8Array(await photo().arrayBuffer()), "image/jpeg");
      if (!encrypted) break;
      w.env.DB_IDX_00 = db;
      await w.settled();
      const has = (await w.rows("SELECT id FROM photos_asset")).length;
      // One of the two, and never a photo in the clear in an encrypted library.
      expect([at, encrypted.status, up.status, has]).toEqual([at, ...(encrypted.status === 201 ? [201, 409, 0] : [409, 201, 1])]);
      if (encrypted.status === 201) expect(w.everything().filter((s) => s.includes("birthday"))).toEqual([]);
      restoreGlobals();
    }
  });
});

describe("what the server cannot do for it", () => {
  it("make thumbnails: the app does, also when one was lost", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    expect((await w.mine.asset(ORG, asset.id)).thumbnail).toBe("icon");
    await w.mine.uploadEncryptedStill(ORG, key, asset, still("thumbnail"));
    expect((await w.mine.asset(ORG, asset.id)).thumbnail).toBe("ready");
    // Another photo's, or one in the clear, is not taken.
    await expect(w.mine.uploadEncryptedStill(ORG, key, { id: asset.id, encrypted: { ...asset.encrypted!, fileId: newFileId() } }, still("thumbnail"))).rejects.toMatchObject({ code: "encryption_required" });
    expect(await errorCode(await w.photos(`/assets/${asset.id}/encrypted/preview?width=1&height=1`, { method: "PUT", body: "preview" }))).toEqual([400, "encryption_required"]);
    expect((await w.photos(`/assets/${asset.id}/encrypted/preview?width=1&height=1`, { method: "PUT", body: "preview", actor: "usr_viewer" })).status).toBe(404);
    // Lost everywhere: the keeper asks for it to be made again, and what comes is an icon, not a mess.
    for (const b of w.buckets.values()) for (const k of [...b.objects.keys()].filter((x) => x.includes("thumb"))) b.objects.delete(k);
    await w.call("/storage/scrubs", "POST", {});
    await w.settle();
    await w.post("/jobs:retry", {});
    expect(await w.run()).toEqual([]);
    expect((await w.mine.asset(ORG, asset.id)).thumbnail).toBe("icon");
    await w.mine.uploadEncryptedStill(ORG, key, asset, still("thumbnail"));
    expect(text(await w.mine.encryptedFile(ORG, key, asset, "thumbnail"))).toBe("thumbnail of the birthday");
    await w.settleFor(8);
    expect(await w.waiting()).toEqual([]);
    expect((await w.mine.asset(ORG, asset.id)).thumbnail).toBe("ready");
  });

  it("show it to someone without the key: no link, no Immich server; and no other file can be put in its place", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    const open = await w.photo();
    expect(await errorCode(await w.photos("/shared-links", { method: "POST", body: JSON.stringify({ assetIds: [open, asset.id] }) }))).toEqual([409, "encrypted"]);
    const album = await w.post<{ id: string }>("/albums", { name: "Both", assetIds: [open, asset.id] });
    const link = await w.post<SharedLink & { key: string }>("/shared-links", { albumId: album.id, allowUpload: true, allowDownload: true, showMetadata: true });
    const visit = (path: string, init: RequestInit = {}) => route(new Request(`https://p/v1/public/photos/shares/${link.key}${path}`, init), w.env as never);
    expect((await data<{ id: string }[]>(await visit("/assets"))).map((a) => a.id)).toEqual([open]);
    expect((await visit(`/assets/${asset.id}/original`)).status).toBe(404);
    // What a visitor adds goes to a library that can take it.
    expect((await visit("/assets", { method: "POST", body: photo(9), headers: { "content-type": "image/jpeg" } })).status).toBe(201);
    expect((await w.rows<{ library_id: string }>("SELECT library_id FROM photos_asset WHERE mime = 'image/jpeg'")).every((r) => r.library_id === w.libraryId)).toBe(true);
    expect(await errorCode(await w.photos(`/assets/${asset.id}/original`, { method: "PUT", body: photo(3), headers: { "content-type": "image/jpeg" } }))).toEqual([409, "encrypted"]);
    const server = (body: unknown) => immich(new Request(`https://immich-gateway.internal/v1/organizations/${ORG}/immich-servers`, { method: "POST", body: JSON.stringify(body), headers: { "x-actor-subject-id": "usr_owner", "x-actor-subject-type": "user" } }), w.env as never);
    expect(await errorCode(await server({ name: "Home", libraryIds: [lib.id] }))).toEqual([409, "encrypted"]);
    expect((await data<{ libraryIds: string[] }>(await server({ name: "Home" }))).libraryIds).toEqual([w.libraryId]);
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify(await key.wrap(WORDS)) }))).toEqual([409, "library_not_empty"]);
  });
});

it("placement treats its files as any others: copies, shards, scrub, trash", async () => {
  const w = await world();
  const { key, lib } = await w.library();
  const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo(), { stills: [still("thumbnail")] });
  const third = await w.bucket("c", "backup");
  await w.settle();
  expect(await w.copies(asset.id)).toHaveLength(3);
  expect(w.on("c").every((k) => k.endsWith(".pxe"))).toBe(true);
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: [...w.cons, third].map((c) => c.id) }));
  await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] });
  await w.settle();
  expect(await w.copies(asset.id)).toEqual([]);
  w.buckets.get("b.test")!.down = true;
  expect(await w.mine.encryptedFile(ORG, key, asset, "original")).toEqual(new Uint8Array(await photo().arrayBuffer()));
  w.buckets.get("b.test")!.down = false;
  await w.post("/assets:trash", { assetIds: [asset.id] });
  await w.post("/assets:delete", { assetIds: [asset.id] });
  await w.settled();
  await w.settle();
  expect(await w.rows("SELECT * FROM photos_asset_encryption")).toEqual([]);
  pass(8 * 86_400_000);
  await w.settle();
  expect(w.everything()).toEqual([]);
});

it("a library is its people's: who is not in it does not get its wrapped key, nor does another workspace", async () => {
  const w = await world();
  const { lib } = await w.library();
  expect((await w.photos(`/libraries/${lib.id}/encryption`, { actor: "usr_admin" })).status).toBe(404);
  await w.json(`/libraries/${lib.id}/members/usr_admin`, { method: "PUT", body: JSON.stringify({ role: "viewer" }) });
  expect((await w.photos(`/libraries/${lib.id}/encryption`, { actor: "usr_admin" })).status).toBe(200);
  await w.json("/tenants", { method: "POST", org: OTHER_ORG });
  expect((await w.photos(`/libraries/${lib.id}/encryption`, { org: OTHER_ORG })).status).toBe(404);
  expect((await w.photos(`/libraries/${w.libraryId}/encryption`)).status).toBe(404);
  for (const body of [{}, { name: "" }, { name: "x", encryption: { key: "abc" } }]) expect((await w.photos("/libraries", { method: "POST", body: JSON.stringify(body) })).status).toBe(400);
  const plain = await w.mine.createLibrary(ORG, { name: "Second" });
  expect(plain).toMatchObject({ name: "Second", encryption: null, role: "owner" });
  expect(((await w.json<{ libraries: PhotosLibrary[] }>("/tenants/current")).libraries.map((l) => l.name))[0]).toBe("Photos");
  const seen = await w.json<PhotoAsset[]>("/trash");
  expect(seen).toEqual([]);
});
