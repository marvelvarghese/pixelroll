import { AzureBlobAdapter, type AdapterError, type AzureConfig } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeAzure } from "./fakes/azure";

const KEY = Buffer.from("not a real key, only the right shape").toString("base64");
const SAS = "sv=2021-12-02&sr=c&sp=racwdl&se=2099-01-01T00%3A00%3A00Z&sig=a%2Bb%2Fc%3D";
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: AdapterError) => e.code);
const world = (accountKey: string = KEY, over: Partial<AzureConfig> = {}) => {
  const d = fakeAzure({ account: "acc", container: "photos", key: KEY, sig: "a+b/c=" });
  return { d, a: new AzureBlobAdapter({ url: "https://acc.blob.core.windows.net/", account: "acc", container: "photos", accountKey, rootPath: "pixelroll", ...over }, d.fetchFn) };
};

describe.each([["an account key", KEY], ["a SAS token", SAS], ["a SAS token as the portal gives it", `?${SAS}`]])("Azure Blob with %s (fake)", (_n, key) => {
  const { d, a } = world(key);
  const denied = new AzureBlobAdapter({ url: "https://acc.blob.core.windows.net", account: "acc", container: "photos", accountKey: "d3Jvbmc=" }, d.fetchFn);
  it.each(conformanceChecks(a, { denied }).map((c) => [c.name, c] as const))("%s", (_t, c) => c.run());
  it("left no blob behind", () => expect([...d.blobs.keys()]).toEqual([]));
});

it("sends the MD5 of every block, so that a damaged one is refused", async () => {
  const { d, a } = world();
  const damaged = new AzureBlobAdapter({ url: "https://acc.blob.core.windows.net", account: "acc", container: "photos", accountKey: SAS }, (u, i) => d.fetchFn(u, u.includes("comp=block&") ? { ...i, body: new Uint8Array(8) } : i));
  const s = await damaged.startUpload("a.mov", { sizeBytes: 8, contentType: "video/mp4" });
  expect(await codeOf(s.write(sampleBytes(8, 1)))).toBe("unavailable");
  const good = await a.startUpload("a.mov", { sizeBytes: 8, contentType: "video/mp4" });
  await good.write(sampleBytes(8, 1));
  expect(await good.complete()).toMatchObject({ verified: true, path: "pixelroll/a.mov" });
});

it("does not mix the blocks of two uploads of one name", async () => {
  const { d, a } = world();
  const [one, two] = [await a.startUpload("a", { sizeBytes: 4, contentType: "x/y" }), await a.startUpload("a", { sizeBytes: 4, contentType: "x/y" })];
  await one.write(new Uint8Array([1, 1, 1, 1]));
  await two.write(new Uint8Array([2, 2, 2, 2]));
  await one.complete();
  expect([...d.blobs.get("pixelroll/a")!.body]).toEqual([1, 1, 1, 1]);
});

it("tells a missing container from a missing file", async () => {
  const { a } = world();
  expect(await a.head("pixelroll/none.jpg")).toBeNull();
  const { a: wrong } = world(KEY, { container: "other" });
  // One after the other: a call that fails while another is waited for would fail the test by itself.
  for (const call of [() => wrong.head("x"), () => wrong.get("x"), () => wrong.list(), () => wrong.put("x", new Uint8Array(1), "x/y")]) expect(await codeOf(call())).toBe("invalid");
});

it("leaves out what is a folder in a hierarchical namespace, and reads names Azure had to encode", async () => {
  const xml = `<EnumerationResults><Blobs><Blob><Name>pixelroll/2026</Name><Properties><ResourceType>directory</ResourceType><Content-Length>0</Content-Length></Properties></Blob><Blob><Name Encoded="true">pixelroll/2026/a%EF%BF%BFb.jpg</Name><Properties><ResourceType>file</ResourceType><Content-Length>3</Content-Length></Properties></Blob></Blobs><NextMarker /></EnumerationResults>`;
  const a = new AzureBlobAdapter({ url: "https://acc.blob.core.windows.net", account: "acc", container: "photos", accountKey: KEY, rootPath: "pixelroll" }, async () => new Response(xml));
  expect((await a.list()).entries).toMatchObject([{ name: "2026/a\uffffb.jpg", sizeBytes: 3, providerChecksum: null }]);
});
