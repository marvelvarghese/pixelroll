import { AzureBlobAdapter, BoxAdapter, copyFile, DropboxAdapter, DriveAdapter, OneDriveAdapter, PCloudAdapter, removeSource, S3Adapter, TransferError, WebDavAdapter, type StorageAdapter } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeAzure } from "./fakes/azure";
import { fakeBox } from "./fakes/box";
import { fakeDropbox } from "./fakes/dropbox";
import { fakeOneDrive } from "./fakes/onedrive";
import { fakePCloud } from "./fakes/pcloud";
import { fakeWebDav } from "./fakes/webdav";
import { fakeS3 } from "./fakes/s3";

const s3Of = (fake: ReturnType<typeof fakeS3>, rootPath = "a") => new S3Adapter({ endpoint: "https://s3.test", bucket: "photos", region: "auto", accessKeyId: "AKIA", secretAccessKey: "s", rootPath }, fake.fetchFn);
const AZURE_KEY = Buffer.from("a key for tests").toString("base64");
const codeOf = async (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e) => (e instanceof TransferError ? e.code : `other: ${e}`));

function pair() {
  const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIA" });
  const box = fakeDropbox({ token: "good" });
  const from: StorageAdapter = s3Of(s3);
  const to: StorageAdapter = new DropboxAdapter({ accessToken: "good", root: "", access: "app" }, box.fetchFn);
  return { s3, box, from, to };
}

describe("copying a file", () => {
  it.each([0, 5, 20 * 1024 * 1024 + 3])("proves the copy by the destination's own checksum (%i bytes)", async (size) => {
    const { from, to, box } = pair();
    const body = sampleBytes(size, 1);
    const src = await from.put("x/a.bin", body, "image/jpeg");
    const c = await copyFile(from, src.path, to, "x/a.bin", { same: "keep" });
    expect(c).toMatchObject({ verifiedBy: "provider", already: false });
    expect(Buffer.from(box.files.get("/x/a.bin")!.body).equals(Buffer.from(body))).toBe(true);
  });

  it("reads it back where the destination can prove nothing", async () => {
    const { from, to } = pair();
    const src = await to.put("a.bin", sampleBytes(500, 1), "x/y");
    const put = from.put.bind(from);
    from.put = async (...a) => ({ ...(await put(...a)), providerChecksum: "not-an-md5" });
    const head = from.head.bind(from);
    from.head = async (p) => {
      const o = await head(p);
      return o && { ...o, providerChecksum: "not-an-md5" };
    };
    expect(await copyFile(to, src.path, from, "a.bin", { same: "keep" })).toMatchObject({ verifiedBy: "reading" });
    // And notices when what is read back is not what was sent.
    from.put = async (k, b, t) => ({ ...(await put(k, b.map((x) => x ^ 1), t)), providerChecksum: "not-an-md5" });
    expect(await codeOf(copyFile(to, src.path, from, "b.bin", { same: "keep" }))).toBe("copy_damaged");
    expect(await from.find("b.bin")).toBeNull();
  });

  it("does not keep a copy of a file that was read wrong", async () => {
    const { from, to } = pair();
    const src = await to.put("a.bin", sampleBytes(500, 1), "x/y");
    to.get = async () => new Response(sampleBytes(500, 2) as BodyInit);
    expect(await codeOf(copyFile(to, src.path, from, "a.bin", { same: "keep" }))).toBe("source_damaged");
    expect(await from.find("a.bin")).toBeNull();
  });

  it("never writes over another file", async () => {
    const { from, to } = pair();
    const src = await from.put("a.bin", sampleBytes(500, 1), "x/y");
    for (const other of [sampleBytes(500, 2), sampleBytes(499, 1)]) {
      const theirs = await to.put("a.bin", other, "x/y");
      expect(await codeOf(copyFile(from, src.path, to, "a.bin", { same: "keep" }))).toBe("name_taken");
      expect(await to.head(theirs.path)).toMatchObject({ providerChecksum: theirs.providerChecksum });
    }
  });

  it("takes the same bytes for a copy when copying, and not when moving", async () => {
    const { from, to } = pair();
    const src = await from.put("a.bin", sampleBytes(500, 1), "x/y");
    await to.put("a.bin", sampleBytes(500, 1), "x/y");
    expect(await copyFile(from, src.path, to, "a.bin", { same: "keep" })).toMatchObject({ already: true, verifiedBy: "provider" });
    expect(await codeOf(copyFile(from, src.path, to, "a.bin", { same: "refuse" }))).toBe("name_taken");
  });

  it("does not mistake one bucket behind two connections for a copy", async () => {
    const { s3, from } = pair();
    const src = await from.put("a.bin", sampleBytes(500, 1), "x/y");
    let began = false;
    expect(await codeOf(copyFile(from, src.path, s3Of(s3), "a.bin", { same: "refuse", begin: async () => void (began = true) }))).toBe("name_taken");
    expect([began, s3.objects.size]).toEqual([false, 1]);
  });

  it("says when the source is gone", async () => {
    const { from, to } = pair();
    expect(await codeOf(copyFile(from, "a/none", to, "none", { same: "keep" }))).toBe("source_gone");
  });
});

describe("a file that appears under the name while the copy is being made", () => {
  const theirs = new TextEncoder().encode("somebody's own file");
  const s3 = (deaf = false): StorageAdapter => s3Of(fakeS3({ bucket: "photos", accessKeyId: "AKIA", deaf }));
  const dav = (o: { deaf?: boolean } = {}): StorageAdapter => new WebDavAdapter({ url: "https://dav.test/dav", username: "me", password: "p", rootPath: "PixelRoll" }, fakeWebDav({ user: "me", pass: "p", ...o }).fetchFn);
  const make: Record<string, () => StorageAdapter> = {
    "S3": () => s3(),
    "Azure": () => new AzureBlobAdapter({ url: "https://acc.blob.core.windows.net", account: "acc", container: "photos", accountKey: AZURE_KEY }, fakeAzure({ account: "acc", container: "photos", key: AZURE_KEY }).fetchFn),
    "WebDAV": () => dav(),
    "Dropbox": () => new DropboxAdapter({ accessToken: "good" }, fakeDropbox({ token: "good" }).fetchFn),
    "OneDrive": () => new OneDriveAdapter({ accessToken: "t" }, fakeOneDrive({ token: "t" }).fetchFn),
    "Box": () => {
      const b = fakeBox({ token: "t" });
      return new BoxAdapter({ accessToken: "t", folderId: b.add("PixelRoll", "0") }, b.fetchFn);
    },
    "pCloud": () => {
      const p = fakePCloud({ tokens: ["t"] });
      return new PCloudAdapter({ accessToken: "t", host: "api.pcloud.com", folderId: String(p.add("t", "PixelRoll", 0)) }, p.fetchFn);
    },
  };
  const sizes = [500, 21_000_000];
  /** Puts their file there right after the adapter was asked for the `n`th time whether the name is free. */
  const appearing = (to: StorageAdapter, n: number) => {
    const [find, put] = [to.find.bind(to), to.put.bind(to)];
    let asked = 0;
    let path = "";
    to.find = async (key) => {
      const there = await find(key);
      if (++asked === n) path = (await put(key, theirs, "text/plain")).path;
      return there;
    };
    return { read: async () => new TextDecoder().decode(await (await to.get(path))!.arrayBuffer()), asked: () => asked };
  };
  const source = async (size: number) => {
    const from = s3Of(fakeS3({ bucket: "photos", accessKeyId: "AKIA" }));
    return { from, path: (await from.put("a.bin", sampleBytes(size, 9), "image/jpeg")).path };
  };

  it.each(Object.keys(make).flatMap((name) => sizes.map((size) => [name, size] as const)))("%s refuses the finishing call itself, and keeps their file (%i bytes)", async (name, size) => {
    const { from, path } = await source(size);
    const to = make[name]!();
    // After the last look, so only the storage itself can notice.
    const other = appearing(to, 2);
    expect(await codeOf(copyFile(from, path, to, "clips/a.bin", { same: "keep" }))).toBe("name_taken");
    expect([other.asked(), await other.read()]).toEqual([2, "somebody's own file"]);
  });

  it.each([["an S3 service that takes no notice of the header", () => s3(true)], ["a WebDAV server that takes none", () => dav({ deaf: true })]] as const)("%s is asked once more right before", async (_n, open) => {
    for (const size of sizes) {
      const { from, path } = await source(size);
      const to = open();
      const other = appearing(to, 1);
      expect(await codeOf(copyFile(from, path, to, "clips/a.bin", { same: "keep" }))).toBe("name_taken");
      expect(await other.read()).toBe("somebody's own file");
    }
  });

  it("is not deleted when the copy turns out bad, nor when nothing says whose it is", async () => {
    for (const blind of [false, true]) {
      const { from, path } = await source(500);
      const to = s3();
      const [put, head] = [to.put.bind(to), to.head.bind(to)];
      let done = false;
      to.put = async (k, b, t, o) => {
        // What is stored is not what was sent; and then somebody saves over it.
        const stored = await put(k, b.map((x) => x ^ 1), t, o);
        if (!blind) await put(k, theirs, "text/plain");
        done = true;
        return { ...stored, providerChecksum: blind ? null : stored.providerChecksum };
      };
      if (blind) to.head = async (p) => {
        const o = await head(p);
        return o && done ? { ...o, providerChecksum: null } : o;
      };
      const err = await copyFile(from, path, to, "a.bin", { same: "keep" }).then(() => null, (e: TransferError) => e);
      expect([err!.code, err!.message]).toEqual(["copy_damaged", expect.stringContaining("was left there")]);
      expect(await to.find("a.bin")).not.toBeNull();
    }
  });
});

describe("removing the source of a move", () => {
  it("leaves one that was changed meanwhile, and accepts one that is gone", async () => {
    const { from, to } = pair();
    const src = await from.put("a.bin", sampleBytes(500, 1), "x/y");
    const { source } = await copyFile(from, src.path, to, "a.bin", { same: "refuse" });
    await from.overwrite(src.path, sampleBytes(500, 9), "x/y");
    expect(await codeOf(removeSource(from, src.path, source))).toBe("source_changed");
    expect(await from.head(src.path)).not.toBeNull();
    await from.overwrite(src.path, sampleBytes(500, 1), "x/y");
    await removeSource(from, src.path, source);
    expect(await from.head(src.path)).toBeNull();
    await removeSource(from, src.path, source);
  });
});

it("every adapter can find", () => {
  for (const A of [S3Adapter, DriveAdapter, DropboxAdapter, OneDriveAdapter, WebDavAdapter]) expect(typeof A.prototype.find).toBe("function");
});
