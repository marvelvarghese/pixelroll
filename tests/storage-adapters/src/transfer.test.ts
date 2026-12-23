import { copyFile, DropboxAdapter, DriveAdapter, OneDriveAdapter, removeSource, S3Adapter, TransferError, WebDavAdapter, type StorageAdapter } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeDropbox } from "./fakes/dropbox";
import { fakeS3 } from "./fakes/s3";

const s3Of = (fake: ReturnType<typeof fakeS3>, rootPath = "a") => new S3Adapter({ endpoint: "https://s3.test", bucket: "photos", region: "auto", accessKeyId: "AKIA", secretAccessKey: "s", rootPath }, fake.fetchFn);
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
