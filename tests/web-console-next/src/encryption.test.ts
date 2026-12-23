import { encryptFile, newFileId, newLibraryKey, openMetadata, PixelRoll, type LibraryKey } from "@saas/sdk";
import { aboutFile, asPicture, gateOf, isBare, knownKey, LockedError, offersEncryption, openFile, plainUnsaid, readMarks, rememberKey, safeType, sameNameEncrypted, sayPlain, tooLargeToEncrypt } from "@web-console-next/components/photos/encryption";
import { sendWith } from "@web-console-next/components/photos/send-file";
import { CANCELLED, type Progress, type Target } from "@web-console-next/components/photos/upload-queue";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = async (b: Blob) => new TextDecoder().decode(await b.arrayBuffer());
let [key, other]: LibraryKey[] = [];
beforeAll(async () => ([key, other] = [await newLibraryKey(), await newLibraryKey()]));

describe("whether photos may go into a library", () => {
  const lib = (keyId: string | null) => ({ encryption: keyId ? { keyId } : null });
  test("the server's word is taken only for what this browser does not know better", () => {
    expect(gateOf(lib(null), null, null)).toEqual({ at: "plain" });
    expect(gateOf(lib(key!.keyId), null, null)).toEqual({ at: "locked" });
    expect(gateOf(lib(key!.keyId), key!.keyId, key!)).toEqual({ at: "open", key });
    // Encrypted when it was last seen here, and now said not to be.
    expect(gateOf(lib(null), key!.keyId, key!)).toEqual({ at: "withdrawn" });
    expect(gateOf(lib(other!.keyId), key!.keyId, key!)).toEqual({ at: "changed" });
    expect(gateOf(lib(key!.keyId), key!.keyId, other!)).toEqual({ at: "locked" });
  });
});

test("new encrypted libraries are offered only where the server says so in as many words", () => {
  expect(offersEncryption({ encryptedLibraries: true })).toBe(true);
  for (const no of [null, {}, { encryptedLibraries: false }, { encryptedLibraries: "true" as never }]) expect(offersEncryption(no)).toBe(false);
});

describe("a photo's file", () => {
  const keyOf = (id: string) => (id === key!.keyId ? key! : null);
  test("is opened with its library's key, and only as what it is", async () => {
    const fileId = newFileId();
    const sealed = new Blob([await encryptFile(key!, fileId, "thumbnail", bytes("picture"))]);
    const opened = await openFile(sealed, "thumbnail", keyOf, fileId);
    expect([await text(opened), opened.type]).toEqual(["picture", "image/webp"]);
    await expect(openFile(sealed, "thumbnail", () => null, fileId)).rejects.toBeInstanceOf(LockedError);
    await expect(openFile(sealed, "thumbnail", keyOf, newFileId())).rejects.toMatchObject({ code: "damaged" });
    await expect(openFile(sealed, "preview", keyOf, fileId)).rejects.toMatchObject({ code: "damaged" });
    // One in the clear in its place is not shown as if it were the person's.
    await expect(openFile(new Blob(["another"]), "thumbnail", keyOf, fileId)).rejects.toMatchObject({ code: "damaged" });
    expect(await text(await openFile(new Blob(["not encrypted"]), "thumbnail", keyOf))).toBe("not encrypted");
  });
  test("is never something a browser would run", () => {
    expect(["image/jpeg", "video/quicktime"].map(safeType)).toEqual(["image/jpeg", "video/quicktime"]);
    for (const bad of ["text/html", "image/svg+xml", "image/SVG+xml", "image/x+xml", "video/x+xml", "video/mp4;x", undefined]) expect(safeType(bad)).toBe("application/octet-stream");
  });
  test("nor is a picture", () => {
    expect(["image/png", "image/svg+xml", "text/html", ""].map((type) => asPicture(new Blob(["x"], { type })).type)).toEqual(["image/png", "application/octet-stream", "application/octet-stream", "application/octet-stream"]);
  });
  test("says what it is before it is encrypted, since the server cannot read it after", async () => {
    const file = Object.assign(new Blob(["no picture at all"], { type: "video/mp4" }), { name: "a.mp4", lastModified: 0 }) as File;
    expect(await aboutFile(file)).toEqual({ filename: "a.mp4", takenAt: "1970-01-01T00:00:00.000Z", kind: "video" });
    expect([tooLargeToEncrypt(94 * 1024 * 1024), tooLargeToEncrypt(95 * 1024 * 1024)]).toEqual([false, true]);
  });
});

describe("sending to a library", () => {
  const file = Object.assign(new Blob(["x"], { type: "video/mp4" }), { name: "a.mp4", lastModified: 0 }) as File;
  function world(o: { open?: LibraryKey | null; known?: string | null; unsaid?: boolean } = {}) {
    const asked: string[] = [];
    const answer = async () => ({ asset: { id: "ast_1", trashedAt: null }, duplicate: false });
    const client = { photos: { upload: () => (asked.push("clear"), answer()), uploadEncrypted: (_o: string, _l: string, k: LibraryKey) => (asked.push(`encrypted ${k.keyId}`), answer()) }, photoUploads: {} };
    const send = sendWith(client as never, () => o.open ?? null, { checksum: async () => undefined, known: () => o.known ?? null, unsaid: () => o.unsaid ?? false });
    return { asked, send: (to: Partial<Target>) => send(file, { orgId: "org_1", libraryId: "lib_1", ...to }, { signal: new AbortController().signal, onProgress: (_p: Progress) => undefined }) };
  }
  test("an encrypted one gets it encrypted, or not at all", async () => {
    const open = world({ open: key! });
    await open.send({ keyId: key!.keyId });
    expect(open.asked).toEqual([`encrypted ${key!.keyId}`]);
    for (const w of [world(), world({ open: other! })]) {
      await expect(w.send({ keyId: key!.keyId })).rejects.toMatchObject({ code: "library_locked" });
      expect(w.asked).toEqual([]);
    }
  });
  test("giving it up stops it, also once the photo is there and its pictures are not", async () => {
    const stills = (["thumbnail", "preview"] as const).map((part) => ({ part, image: new Blob(["x"]), width: 1, height: 1 }));
    const ID = newFileId();
    const sent = async (o: { stopAt?: string; why?: string; duplicate?: boolean; thumbnail?: string; there?: string }) => {
      const asked: string[] = [];
      const stop = new AbortController();
      const step = async (name: string, signal?: AbortSignal) => {
        asked.push(name);
        if (o.stopAt === name) stop.abort(o.why);
        signal?.throwIfAborted();
      };
      const client = {
        photos: {
          file: async () => new Blob([await encryptFile(key!, ID, "original", new Blob([o.there ?? "x"]))]),
          uploadEncrypted: async (..._a: unknown[]) => (await step("photo"), { asset: { id: "ast_1", trashedAt: null, thumbnail: o.thumbnail ?? "pending", encrypted: { keyId: key!.keyId, fileId: ID } }, duplicate: o.duplicate ?? false }),
          uploadEncryptedStill: async (_o: string, _k: LibraryKey, _a: unknown, still: { part: string }, { signal }: { signal: AbortSignal }) => (signal.throwIfAborted(), step(still.part, signal)),
        },
        photoLibrary: { trash: async (_o: string, ids: string[]) => void asked.push(`trash ${ids.join()}`) },
        photoUploads: {},
      };
      const send = sendWith(client as never, () => key!, { known: () => null, describe: async () => ({ filename: "a.jpg", stills }) });
      const ok = await send(file, { orgId: "org_1", libraryId: "lib_1", keyId: key!.keyId }, { signal: stop.signal, onProgress: () => undefined }).then(() => true, () => false);
      return { ok, asked };
    };
    expect(await sent({})).toEqual({ ok: true, asked: ["photo", "thumbnail", "preview"] });
    expect(await sent({ stopAt: "photo", why: CANCELLED })).toEqual({ ok: false, asked: ["photo", "trash ast_1"] });
    // Only the page was left: it stays, and the next time its pictures are made up for.
    expect(await sent({ stopAt: "thumbnail" })).toEqual({ ok: false, asked: ["photo", "thumbnail"] });
    expect(await sent({ duplicate: true })).toEqual({ ok: true, asked: ["photo", "thumbnail", "preview"] });
    expect(await sent({ duplicate: true, thumbnail: "ready" })).toEqual({ ok: true, asked: ["photo"] });
    // The server says "you have it" and names another photo: that one gets no thumbnail of this file.
    expect(await sent({ duplicate: true, there: "y" })).toEqual({ ok: true, asked: ["photo"] });
    // It was there before: giving up this file does not take it away.
    expect(await sent({ duplicate: true, stopAt: "photo", why: CANCELLED })).toEqual({ ok: false, asked: ["photo"] });
  });
  test("one that this browser knows as encrypted gets nothing in the clear, whatever is said of it", async () => {
    const w = world({ known: key!.keyId });
    await expect(w.send({})).rejects.toMatchObject({ code: "encryption_doubtful" });
    expect(w.asked).toEqual([]);
    await world().send({});
  });
  test("a key that is open, or nobody having said that it is right, stops one in the clear too", async () => {
    for (const [o, code] of [[{ open: key! }, "encryption_doubtful"], [{ unsaid: true }, "plain_unsaid"]] as const) {
      const w = world(o);
      await expect(w.send({})).rejects.toMatchObject({ code });
      expect(w.asked).toEqual([]);
    }
  });
  test("an encrypted library and another never go by one name", () => {
    const all = [{ id: "a", name: "Photos", encryption: null }, { id: "b", name: "Papers", encryption: { keyId: "0" } }] as never;
    const clash = (name: string, encrypted: boolean, id?: string) => sameNameEncrypted(all, name, { ...(id ? { id } : {}), encryption: encrypted ? {} : null });
    expect([clash(" photos", true), clash("Papers", false), clash("Photos", false), clash("Papers", true, "b"), clash("Other", true)]).toEqual([true, true, false, false, false]);
  });
  test("what is known of a library outlives the browser's storage, and one that is not encrypted is asked about by its name", () => {
    const store = new Map<string, string>();
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    // Its keys are its own, as in a browser.
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new Proxy(fake, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }) });
    try {
      expect(plainUnsaid("lib_new", "Home")).toBe(false);
      // From an earlier visit, and only seen here before the browser forgets it.
      store.set("pixelroll.encrypted.lib_mine", "0123456789abcdef");
      readMarks();
      store.clear();
      expect(knownKey("lib_mine")).toBe("0123456789abcdef");
      expect(gateOf({ encryption: null }, null, key!)).toEqual({ at: "withdrawn" });
      expect([isBare({ libraryId: "lib_mine" }), isBare({ libraryId: "lib_new" }), isBare({ libraryId: "lib_new" }, "lib_mine")]).toEqual([true, false, true]);
      expect(plainUnsaid("lib_new", "Home")).toBe(true);
      sayPlain("lib_new", "Home");
      expect([...store.values()].join()).not.toContain("Home");
      expect([plainUnsaid("lib_new", "Home"), plainUnsaid("lib_new", "Family (encrypted)"), plainUnsaid("lib_other", "Home")]).toEqual([false, true, true]);
      rememberKey("lib_mine", null);
      expect(plainUnsaid("lib_other", "Home")).toBe(false);
    } finally {
      if (real) Object.defineProperty(globalThis, "localStorage", real);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe("the SDK", () => {
  test("does not encrypt a thumbnail for a photo the server put in the place of the one that was sent", async () => {
    for (const lie of [true, false]) {
      const asked: string[] = [];
      const client = new PixelRoll({
        baseUrl: "https://api.example",
        fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
          asked.push(`${init?.method} ${new URL(String(url)).pathname.split("/").at(-1)}`);
          if (init?.method === "PUT") return Response.json({ data: {} });
          const about = JSON.parse(atob(new Headers(init?.headers).get("x-pixelroll-encryption")!.replace(/-/g, "+").replace(/_/g, "/"))) as { fileId: string };
          return Response.json({ data: { asset: { id: "ast_1", encrypted: { keyId: key!.keyId, fileId: lie ? newFileId() : about.fileId } }, duplicate: false } });
        },
      });
      const up = client.photos.uploadEncrypted("org_1", "lib_1", key!, new Blob(["x"]), { stills: [{ part: "thumbnail", image: new Blob(["y"]), width: 1, height: 1 }] });
      if (lie) await expect(up).rejects.toMatchObject({ code: "damaged" });
      else await up;
      expect(asked).toEqual(lie ? ["POST assets"] : ["POST assets", "PUT thumbnail"]);
    }
  });
  test("leaves out a name that is none", async () => {
    const id = newFileId();
    const seal = async (v: unknown) => btoa(String.fromCharCode(...(await encryptFile(key!, id, "metadata", new TextEncoder().encode(JSON.stringify(v))))));
    expect(await openMetadata(key!, id, await seal({ name: {}, mime: 4, iso: 100 }))).toEqual({ iso: 100 });
    expect(await openMetadata(key!, id, await seal([1]))).toEqual({});
  });
});
