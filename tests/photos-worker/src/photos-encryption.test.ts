import type { PhotoAsset, PhotosLibrary, SharedLink } from "@saas/contracts/photos";
import type { StoragePool } from "@saas/contracts/placement";
import { decryptFile, newFileId, newLibraryKey, openMetadata, openWithPassphrase, openWithRecoveryKey, PixelRoll, encryptFile, type LibraryKey } from "@saas/sdk";
import { route } from "@photos-worker/router";
import { route as immich } from "@immich-gateway-worker/router";
import { handlePhotosRoute } from "@api-edge/photos-facade";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  w.env.ENCRYPTED_LIBRARIES = "true";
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
    return { key, lib: await mine.createLibrary(ORG, { name: "Private", encryption: await key.wrap(WORDS), recoveryKeySaved: true }) };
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
    // The checksum there is says nothing about the file on a phone.
    expect((await w.post<{ proofs: unknown[] }>("/assets:prove", { assetIds: [asset.id] })).proofs).toEqual([{ assetId: asset.id, at: expect.any(String), proven: false, why: "encrypted" }]);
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
    const put = (lib: string, actor?: string) => w.photos(`/libraries/${lib}/encryption`, { method: "PUT", body: JSON.stringify({ ...e, recoveryKeySaved: true }), ...(actor ? { actor } : {}) });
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
          encrypted = await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...e, recoveryKeySaved: true }) });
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
    // Nor put in a link that is there already.
    const one = await w.post<SharedLink>("/shared-links", { assetIds: [open] });
    expect(await errorCode(await w.photos(`/shared-links/${one.id}/assets`, { method: "POST", body: JSON.stringify({ assetIds: [asset.id] }) }))).toEqual([409, "encrypted"]);
    expect((await w.json<SharedLink>(`/shared-links/${one.id}`)).assetCount).toBe(1);
    const album = await w.post<{ id: string }>("/albums", { name: "Both", assetIds: [open, asset.id] });
    const link = await w.post<SharedLink & { key: string }>("/shared-links", { albumId: album.id, allowUpload: true, allowDownload: true, showMetadata: true });
    const visit = (path: string, init: RequestInit = {}) => route(new Request(`https://p/v1/public/photos/shares/${link.key}${path}`, init), w.env as never);
    expect((await data<{ id: string }[]>(await visit("/assets"))).map((a) => a.id)).toEqual([open]);
    expect((await visit(`/assets/${asset.id}/original`)).status).toBe(404);
    // Nor that there is another.
    expect(await data<unknown>(await visit(""))).toMatchObject({ assetCount: 1, coverAssetId: open });
    // What a visitor adds goes to a library that can take it.
    expect((await visit("/assets", { method: "POST", body: photo(9), headers: { "content-type": "image/jpeg" } })).status).toBe(201);
    expect((await w.rows<{ library_id: string }>("SELECT library_id FROM photos_asset WHERE mime = 'image/jpeg'")).every((r) => r.library_id === w.libraryId)).toBe(true);
    expect(await errorCode(await w.photos(`/assets/${asset.id}/original`, { method: "PUT", body: photo(3), headers: { "content-type": "image/jpeg" } }))).toEqual([409, "encrypted"]);
    // Nor is an edit kept beside it, where the picture would lie unencrypted (PXE-2).
    const edit = Buffer.from(JSON.stringify({ version: 1, adjust: { warmth: 30 } })).toString("base64url");
    expect(await errorCode(await w.photos(`/assets/${asset.id}/edit`, { method: "PUT", body: photo(3), headers: { "content-type": "image/jpeg", "x-pixelroll-edit": edit } }))).toEqual([409, "encrypted"]);
    const server = (body: unknown) => immich(new Request(`https://immich-gateway.internal/v1/organizations/${ORG}/immich-servers`, { method: "POST", body: JSON.stringify(body), headers: { "x-actor-subject-id": "usr_owner", "x-actor-subject-type": "user" } }), w.env as never);
    expect(await errorCode(await server({ name: "Home", libraryIds: [lib.id] }))).toEqual([409, "encrypted"]);
    expect((await data<{ libraryIds: string[] }>(await server({ name: "Home" }))).libraryIds).toEqual([w.libraryId]);
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await key.wrap(WORDS)), recoveryKeySaved: true }) }))).toEqual([409, "library_not_empty"]);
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

describe("on the way in", () => {
  it("an encrypted photo gets through the public API, whose edge passes on only what it knows", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const caches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = { default: { match: async () => undefined, put: async () => undefined } };
    try {
      const env = {
        ...w.env,
        PHOTOS_WORKER: { fetch: (u: string, i: RequestInit) => route(new Request(u, { ...i, duplex: "half" } as RequestInit), w.env as never) },
        IDENTITY_WORKER: { fetch: async () => Response.json({ data: { actor: { actorId: "usr_owner", actorType: "user" }, user: { id: "usr_owner", email: "o@example.com" } } }) },
      };
      const app = new PixelRoll({ baseUrl: "https://api.test", auth: { kind: "bearer", token: "sps_ses_x" }, fetch: (async (u: string, i: RequestInit) => handlePhotosRoute(new Request(u, i), env as never, "req_1", new URL(u).pathname)) as unknown as typeof fetch }).photos;
      const { asset } = await app.uploadEncrypted(ORG, lib.id, key, photo());
      expect(asset.encrypted).toMatchObject({ keyId: key.keyId });
    } finally {
      (globalThis as { caches?: unknown }).caches = caches;
    }
  });

  it("the Immich apps are given a library they can read, never the encrypted one", async () => {
    const w = await world();
    const gateway = (path: string, body: unknown, who = "usr_owner") => immich(new Request(`https://immich-gateway.internal/v1/organizations/${ORG}${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-actor-subject-id": who, "x-actor-subject-type": "user", "x-actor-email": `${who}@example.com` } }), { ...w.env, PUBLIC_GATEWAY_URL: "https://gw.test" } as never);
    await w.photos("/tenants/current", { actor: "usr_admin" });
    const server = await data<{ id: string }>(await gateway("/immich-servers", { name: "Home" }, "usr_admin"));
    // Their only library, which they had encrypted before they signed in.
    const key = await newLibraryKey();
    expect((await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await key.wrap(WORDS)), recoveryKeySaved: true }) })).status).toBe(201);
    expect((await gateway(`/immich-servers/${server.id}/app-passwords`, { label: "phone" })).status).toBe(201);
    const on = (await (w.env.DB_CONTROL as D1Database).prepare("SELECT l.library_id, m.user_id FROM immich_server_library l JOIN photos_library_member m ON m.library_id = l.library_id WHERE m.user_id = 'usr_owner'").all<{ library_id: string }>()).results;
    expect(on).toHaveLength(1);
    expect(on[0]!.library_id).not.toBe(w.libraryId);
  });

  /** Stops the PUT that encrypts the owner's library right after its row is written, with `then` done at that moment. */
  const cutOff = async (w: Awaited<ReturnType<typeof world>>, key: LibraryKey, then: () => Promise<unknown>) => {
    const db = w.env.DB_IDX_00 as D1Database;
    let counts = 0;
    let gone = false;
    const wrap = (q: string, s: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(s, {
        get: (t, k) => {
          const f = t[k as keyof D1PreparedStatement] as (...a: unknown[]) => unknown;
          if (k === "bind") return (...a: unknown[]) => wrap(q, f.apply(t, a) as D1PreparedStatement);
          if (typeof f !== "function") return f;
          return async (...a: unknown[]) => {
            // First it counts none; the second count is after its row was written.
            if (/count\(\*\)/i.test(q) && /FROM photos_asset /.test(q) && ++counts === 2) gone = true;
            if (gone) throw new Error("the Worker is gone");
            const out = await f.apply(t, a);
            if (counts === 1 && !gone) {
              counts = 1.5;
              w.env.DB_IDX_00 = db;
              await then();
              w.env.DB_IDX_00 = watched;
              counts = 1;
            }
            return out;
          };
        },
      });
    const watched = { prepare: (q: string) => wrap(q, db.prepare(q)), batch: (s: D1PreparedStatement[]) => db.batch(s) } as unknown as D1Database;
    w.env.DB_IDX_00 = watched;
    const res = await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await key.wrap(WORDS)), recoveryKeySaved: true }) }).then((r) => r.status, () => "cut");
    w.env.DB_IDX_00 = db;
    expect(gone).toBe(true);
    return res;
  };
  const sweep = async (w: Awaited<ReturnType<typeof world>>, now?: number) => (await import("@photos-worker/encryption")).sweepUnencrypted(w.env as never, now);
  const encryptedNow = async (w: Awaited<ReturnType<typeof world>>) => (await w.photos(`/libraries/${w.libraryId}/encryption`)).status === 200;

  it("a photo its owner was told is stored is still there after the daily sweep, and the library is not encrypted", async () => {
    const w = await world();
    const key = await newLibraryKey();
    let id = "";
    await cutOff(w, key, async () => {
      if (!id) id = await w.photo();
    });
    expect(await encryptedNow(w)).toBe(true);
    expect(await sweep(w)).toEqual({ withdrawn: 1, trashed: 0 });
    expect(await encryptedNow(w)).toBe(false);
    await w.settle();
    expect(await w.rows("SELECT id, trashed_at FROM photos_asset")).toEqual([{ id, trashed_at: null }]);
    expect((await w.photos(`/assets/${id}/original`)).status).toBe(200);
    expect((await w.vouched()).get(id)).toBe(2);
    expect((await w.events()).map((e) => e.type)).toContain("photos.library.encryption_withdrawn");
    expect(await sweep(w)).toEqual({ withdrawn: 0, trashed: 0 });
    // It takes plain photos again, and can be encrypted once it is empty.
    await w.photo();
    const again = await newLibraryKey();
    const put = async () => w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await again.wrap(WORDS)), recoveryKeySaved: true }) });
    expect(await errorCode(await put())).toEqual([409, "library_not_empty"]);
    const all = (await w.rows<{ id: string }>("SELECT id FROM photos_asset")).map((r) => r.id);
    await w.post("/assets:trash", { assetIds: all });
    await w.post("/assets:delete", { assetIds: all });
    expect((await put()).status).toBe(201);
    expect((await w.mine.libraryEncryption(ORG, w.libraryId)).keyId).toBe(again.keyId);
  });

  it("asked again after an answer that never came, the library says that a photo was first", async () => {
    const w = await world();
    const key = await newLibraryKey();
    let id = "";
    await cutOff(w, key, async () => {
      if (!id) id = await w.photo();
    });
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await key.wrap(WORDS)), recoveryKeySaved: true }) }))).toEqual([409, "library_not_empty"]);
    expect(await encryptedNow(w)).toBe(false);
    expect((await w.photos(`/assets/${id}/original`)).status).toBe(200);
  });

  it("with encrypted photos beside it, a plain one goes to the photo trash, where its owner can take it out", async () => {
    const w = await world();
    const plain = await w.photo();
    const { key, lib } = await w.library();
    const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    await w.settle();
    await w.rows("UPDATE photos_asset SET library_id = ? WHERE id = ? RETURNING id", lib.id, plain);
    expect(await sweep(w)).toEqual({ withdrawn: 0, trashed: 1 });
    expect(await w.mine.libraryEncryption(ORG, lib.id)).toMatchObject({ keyId: key.keyId });
    expect((await w.json<{ id: string }[]>("/trash")).map((a) => a.id)).toEqual([plain]);
    expect((await w.events()).some((e) => e.type === "photos.asset.trashed" && e.payload.includes("not_encrypted") && e.payload.includes(plain))).toBe(true);
    await w.settle();
    expect((await w.vouched()).get(plain)).toBe(2);
    expect((await w.photos(`/assets/${plain}/original`)).status).toBe(200);
    expect((await w.vouched()).get(asset.id)).toBe(2);
    expect(await sweep(w)).toEqual({ withdrawn: 0, trashed: 0 });
    // Taken out by its owner, it is let be once the library is a week old.
    await w.post("/assets:restore", { assetIds: [plain] });
    expect(await sweep(w, Date.now() + 8 * 86_400_000)).toEqual({ withdrawn: 0, trashed: 0 });
  });

  it("an encrypted photo that comes in while the library is taken back is never left without its key", async () => {
    let kept = 0;
    let refused = 0;
    for (let at = 1; at <= 12; at++) {
      const w = await world();
      const key = await newLibraryKey();
      let id = "";
      await cutOff(w, key, async () => {
        if (!id) id = await w.photo();
      });
      // At each call the sweep makes to the photos' database, before and after it sets the key aside.
      let n = 0;
      let up: { ok: true; id: string } | { ok: false } | undefined;
      const db = w.env.DB_IDX_00 as D1Database;
      const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(s, {
          get: (t, k) => {
            const f = t[k as keyof D1PreparedStatement] as (...a: unknown[]) => unknown;
            if (k === "bind") return (...a: unknown[]) => wrap(f.apply(t, a) as D1PreparedStatement);
            if (k !== "all" && k !== "first" && k !== "run") return f;
            return async (...a: unknown[]) => {
              if (++n === at) {
                w.env.DB_IDX_00 = db;
                up = await w.mine.uploadEncrypted(ORG, w.libraryId, key, photo(at)).then((u) => ({ ok: true as const, id: u.asset.id }), () => ({ ok: false as const }));
              }
              return f.apply(t, a);
            };
          },
        });
      w.env.DB_IDX_00 = { prepare: (q: string) => wrap(db.prepare(q)), batch: (s: D1PreparedStatement[]) => db.batch(s) } as unknown as D1Database;
      await sweep(w);
      w.env.DB_IDX_00 = db;
      if (!up) break;
      // The plain one is there in any case.
      expect((await w.photos(`/assets/${id}/original`)).status).toBe(200);
      if (up.ok) {
        kept++;
        expect([at, (await w.mine.libraryEncryption(ORG, w.libraryId)).keyId]).toEqual([at, key.keyId]);
        expect(await w.mine.encryptedFile(ORG, key, await w.mine.asset(ORG, up.id), "original")).toHaveLength(JPEG.byteLength + 1);
      } else refused++;
      restoreGlobals();
    }
    expect(kept).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  it("a key that was set aside when the sweep was cut off is in use again after the next one, if a photo needs it", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    await (w.env.DB_CONTROL as D1Database).prepare("UPDATE photos_library_encryption SET withdrawn_at = 1, created_at = 1 WHERE library_id = ?").bind(lib.id).run();
    await expect(w.mine.libraryEncryption(ORG, lib.id)).rejects.toMatchObject({ status: 404 });
    expect(await sweep(w)).toEqual({ withdrawn: 0, trashed: 0 });
    expect((await openWithPassphrase(await w.mine.libraryEncryption(ORG, lib.id), WORDS)).keyId).toBe(key.keyId);
    expect(await w.mine.encryptedFile(ORG, key, asset, "original")).toHaveLength(JPEG.byteLength + 1);
  });

  it("of two devices that encrypt a library at once, one is refused and does not take the other's key away", async () => {
    const w = await world();
    const [one, two] = [await newLibraryKey(), await newLibraryKey()];
    const put = async (k: LibraryKey) => w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await k.wrap(WORDS)), recoveryKeySaved: true }) });
    const res = await Promise.all([put(one), put(two)]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await w.mine.libraryEncryption(ORG, w.libraryId)).keyId).toBe((res[0]!.status === 201 ? one : two).keyId);
  });

  it("no library becomes encrypted before its owner said that the recovery key is saved", async () => {
    const w = await world();
    const e = await (await newLibraryKey()).wrap(WORDS);
    const put = (body: unknown) => w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify(body) });
    for (const more of [{}, { recoveryKeySaved: false }, { recoveryKeySaved: "yes" }]) {
      const res = await put({ ...e, ...more });
      expect(await res.clone().text()).toContain("PixelRoll cannot help");
      expect(await errorCode(res)).toEqual([409, "consent_required"]);
      expect(await errorCode(await w.photos("/libraries", { method: "POST", body: JSON.stringify({ name: "P", encryption: e, ...more }) }))).toEqual([409, "consent_required"]);
    }
    expect((await (w.env.DB_CONTROL as D1Database).prepare("SELECT * FROM photos_library_encryption").all()).results).toEqual([]);
    expect((await put({ ...e, recoveryKeySaved: true })).status).toBe(201);
    // A new passphrase for the same key is no new promise.
    expect((await put(e)).status).toBe(200);
  });

  it("AI and encryption are not on together", async () => {
    const w = await world();
    const { lib } = await w.library();
    expect(await errorCode(await w.photos(`/libraries/${lib.id}/ai`, { method: "PUT", body: JSON.stringify({ optedIn: true }) }))).toEqual([409, "encrypted"]);
    await (w.env.DB_CONTROL as D1Database).prepare(`UPDATE photos_library SET ai_optin = '{"optedIn":true}' WHERE id = ?`).bind(w.libraryId).run();
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: JSON.stringify({ ...(await (await newLibraryKey()).wrap(WORDS)), recoveryKeySaved: true }) }))).toEqual([409, "conflict"]);
  });
});

it("the recovery key and the files are enough, also for photos kept in pieces, and a piece too few is said", async () => {
  const w = await world();
  const { key, lib } = await w.library();
  const third = await w.bucket("c", "backup");
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: [...w.cons, third].map((c) => c.id) }));
  await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] });
  const ids = [await w.mine.uploadEncrypted(ORG, lib.id, key, photo(1), { stills: [still("thumbnail")] }), await w.mine.uploadEncrypted(ORG, lib.id, key, photo(2))].map((u) => u.asset.id);
  await w.settle();
  expect(await w.copies(ids[0]!)).toEqual([]);
  const dir = mkdtempSync(join(tmpdir(), "pxe-shards-"));
  try {
    const download = (names: string[], to: string) => {
      for (const n of names) {
        for (const [k, o] of w.buckets.get(`${n}.test`)!.objects) {
          mkdirSync(dirname(join(dir, to, n, k)), { recursive: true });
          writeFileSync(join(dir, to, n, k), o.body);
        }
      }
    };
    const kit = await key.recoveryKey();
    const run = (from: string, to: string) => spawnSync(process.execPath, [join(process.cwd(), "../../packages/sdk/decrypt-photos.mjs"), join(dir, from), join(dir, to)], { input: `${kit}\n`, encoding: "utf8" });
    // Two of the three services are enough.
    download(["b", "c"], "two");
    const r = run("two", "out");
    expect([r.status, r.stdout.trim()]).toEqual([0, "2 photos decrypted."]);
    for (const [i, id] of ids.entries()) expect(new Uint8Array(readFileSync(join(dir, "out", `${id}.jpg`)))).toEqual(new Uint8Array(await photo(i + 1).arrayBuffer()));
    download(["a"], "one");
    const one = run("one", "none");
    expect([one.status, one.stdout.trim(), readdirSync(join(dir, "none"))]).toEqual([1, "0 photos decrypted, 2 not.", []]);
    expect(one.stderr).toContain("needs 2 of them; there are 1");
    mkdirSync(join(dir, "empty"));
    expect(run("empty", "nothing").status).toBe(1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

describe("the switch for making encrypted libraries", () => {
  const body = async (key: LibraryKey, more: Record<string, unknown> = {}) => JSON.stringify({ ...(await key.wrap(WORDS)), recoveryKeySaved: true, ...more });
  const kept = async (w: Awaited<ReturnType<typeof world>>) => (await (w.env.DB_CONTROL as D1Database).prepare("SELECT library_id, withdrawn_at FROM photos_library_encryption").all()).results;

  it.each([undefined, "", "false", "1", "TRUE", " true"])("set to %j, none can be made, nothing is written and the app can know", async (value) => {
    const w = await world();
    if (value === undefined) delete w.env.ENCRYPTED_LIBRARIES;
    else w.env.ENCRYPTED_LIBRARIES = value;
    const key = await newLibraryKey();
    const before = (await w.mine.current(ORG)).libraries;
    expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: await body(key) }))).toEqual([409, "feature_off"]);
    expect(await errorCode(await w.photos("/libraries", { method: "POST", body: JSON.stringify({ name: "Private", encryption: await key.wrap(WORDS), recoveryKeySaved: true }) }))).toEqual([409, "feature_off"]);
    expect(await kept(w)).toEqual([]);
    expect(await w.mine.current(ORG)).toMatchObject({ libraries: before, encryptedLibraries: false });
    expect((await w.mine.setup(ORG)).encryptedLibraries).toBe(false);
    // Any other library can.
    expect(await w.mine.createLibrary(ORG, { name: "Second" })).toMatchObject({ name: "Second", encryption: null });
  });

  it("on, they can be made, and the app can know", async () => {
    const w = await world();
    expect([(await w.mine.current(ORG)).encryptedLibraries, (await w.mine.setup(ORG)).encryptedLibraries]).toEqual([true, true]);
    expect((await w.library()).lib.encryption).not.toBeNull();
    expect((await w.photos(`/libraries/${w.libraryId}/encryption`, { method: "PUT", body: await body(await newLibraryKey()) })).status).toBe(201);
  });

  it("switched off later, a library that is encrypted is opened, added to, read and given a new passphrase as before", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    delete w.env.ENCRYPTED_LIBRARIES;
    expect((await openWithPassphrase(await w.mine.libraryEncryption(ORG, lib.id), WORDS)).keyId).toBe(key.keyId);
    const { asset } = await w.mine.uploadEncrypted(ORG, lib.id, key, photo(), { filename: "a.jpg", stills: [still("thumbnail")] });
    expect(await w.mine.encryptedFile(ORG, key, await w.mine.asset(ORG, asset.id), "original")).toEqual(new Uint8Array(await photo().arrayBuffer()));
    expect(await errorCode(await w.photos(`/libraries/${lib.id}/assets`, { method: "POST", body: JPEG, headers: { "content-type": "image/jpeg" } }))).toEqual([400, "encryption_required"]);
    await w.mine.setLibraryEncryption(ORG, lib.id, await key.wrap("another passphrase entirely"));
    expect((await openWithPassphrase(await w.mine.libraryEncryption(ORG, lib.id), "another passphrase entirely")).keyId).toBe(key.keyId);
    expect((await w.mine.current(ORG)).libraries.find((l) => l.id === lib.id)!.encryption).toEqual({ keyId: key.keyId });
  });

  it("off, a library whose key was set aside does not become encrypted again, unless an encrypted photo there needs the key", async () => {
    const w = await world();
    const { key, lib } = await w.library();
    const aside = () => (w.env.DB_CONTROL as D1Database).prepare("UPDATE photos_library_encryption SET withdrawn_at = 5 WHERE library_id = ?").bind(lib.id).run();
    await aside();
    delete w.env.ENCRYPTED_LIBRARIES;
    const put = async () => w.photos(`/libraries/${lib.id}/encryption`, { method: "PUT", body: await body(key) });
    expect(await errorCode(await put())).toEqual([409, "feature_off"]);
    expect(await kept(w)).toEqual([{ library_id: lib.id, withdrawn_at: 5 }]);
    w.env.ENCRYPTED_LIBRARIES = "true";
    expect((await put()).status).toBe(201);
    await w.mine.uploadEncrypted(ORG, lib.id, key, photo());
    await aside();
    delete w.env.ENCRYPTED_LIBRARIES;
    await (await import("@photos-worker/encryption")).sweepUnencrypted(w.env as never);
    expect(await kept(w)).toEqual([{ library_id: lib.id, withdrawn_at: null }]);
  });
});
