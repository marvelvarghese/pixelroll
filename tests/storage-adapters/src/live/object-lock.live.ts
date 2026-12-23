import { AdapterError, S3Adapter, signV4, sha256Hex, type S3Config } from "@saas/storage-adapters";

// Object Lock on a server that has it (MinIO, in the storage conformance
// workflow). NEVER on a real bucket: what is locked here stays until its time
// is over, and nobody can take it away before. Runs only when a bucket's name is
// given, and makes that bucket.
//
//   CONFORMANCE_LOCK_BUCKET  a bucket to make, on the server of CONFORMANCE_CONFIG

const name = process.env.CONFORMANCE_LOCK_BUCKET;
const config = { ...(JSON.parse(process.env.CONFORMANCE_CONFIG ?? "{}") as S3Config), ...(name ? { bucket: name } : {}) };
const local = /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(config.endpoint ?? "");
// The conformance run on MinIO is where this is for: there it is not skipped without a word.
if (!name && local) throw new Error("CONFORMANCE_LOCK_BUCKET is not set, so Object Lock would not be tried");

/** A request the adapter would never make, with the connection's own key. */
async function raw(method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const url = new URL(`${config.endpoint}/${path}`);
  const signed = await signV4({ method, url, headers, payloadHash: await sha256Hex(new Uint8Array()), accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: config.region, amzDate: new Date().toISOString().replace(/[-:]|\.\d+/g, "") });
  delete signed.host;
  const res = await fetch(url, { method, headers: signed });
  return { status: res.status, text: await res.text() };
}

(name ? describe : describe.skip)("Object Lock, live", () => {
  // Not before it runs: where it is skipped, the server is Azure or WebDAV, and its config is not one for S3.
  let a: S3Adapter;
  const body = new TextEncoder().encode("a photo nobody may delete");
  const day = 86_400_000;
  const read = async (path: string) => (await a.get(path))?.text() ?? null;
  const versions = async (key: string) => [...(await raw("GET", `${name}?versions=&prefix=${encodeURIComponent(key)}`)).text.matchAll(/<VersionId>([^<]+)</g)].map((m) => m[1]!);

  beforeAll(async () => {
    if (!local) throw new Error("only a server on this machine is locked for a test");
    a = new S3Adapter(config);
    const made = await raw("PUT", name!, { "x-amz-bucket-object-lock-enabled": "true" });
    if (made.status !== 200 && !made.text.includes("BucketAlreadyOwnedByYou")) throw new Error(`making the bucket answered ${made.status}`);
  });

  it("is told apart from a bucket without it", async () => {
    expect(await a.lock.enabled()).toBe(true);
    expect(await new S3Adapter(JSON.parse(process.env.CONFORMANCE_CONFIG!) as S3Config).lock.enabled()).toBe(false);
  });

  it.each(["governance", "compliance"] as const)("%s: the connection's own credentials cannot delete a locked copy", async (mode) => {
    const s = await a.put(`${mode}/é a.jpg`, body, "image/jpeg");
    expect(await a.lock.get(s.path)).toBeNull();
    const until = Date.now() + day;
    const lock = await a.lock.set(s.path, until, mode);
    expect(lock.mode).toBe(mode);
    expect(Math.abs(lock.until - until)).toBeLessThan(1000);
    const [version] = await versions(s.path);
    const gone = await raw("DELETE", `${name}/${s.path.split("/").map(encodeURIComponent).join("/")}?versionId=${version}`);
    expect(gone.status).toBeGreaterThanOrEqual(400);
    expect(await read(s.path)).toBe("a photo nobody may delete");
    // Longer is allowed; shorter is not.
    expect((await a.lock.set(s.path, until + day, mode)).until).toBeGreaterThan(until + day - 1000);
    await expect(a.lock.set(s.path, until - day / 2, mode)).rejects.toBeInstanceOf(AdapterError);
  });

  it("brings back a locked copy that was deleted, and one that was written over", async () => {
    const s = await a.put("thief/a.jpg", body, "image/jpeg");
    await a.lock.set(s.path, Date.now() + day, "compliance");
    // What a thief with the key can do.
    await a.delete(s.path);
    await a.delete(s.path);
    expect(await a.head(s.path)).toBeNull();
    expect(await a.lock.recover(s.path, "not-its-checksum")).toBe(false);
    expect(await a.lock.recover(s.path, s.providerChecksum!)).toBe(true);
    expect([await read(s.path), Boolean(await a.lock.get(s.path))]).toEqual(["a photo nobody may delete", true]);
    await a.overwrite(s.path, new TextEncoder().encode("pay me"), "text/plain");
    await a.delete(s.path);
    expect(await a.lock.recover(s.path, s.providerChecksum!)).toBe(true);
    expect(await read(s.path)).toBe("a photo nobody may delete");
    // It is a new version, so it is to be locked again.
    expect(await a.lock.get(s.path)).toBeNull();
  });

  it("a file that is not there, or a bucket without it, has no lock", async () => {
    expect(await a.lock.get("pixelroll/none.jpg")).toBeNull();
    expect(await a.lock.recover("pixelroll/none.jpg", "x")).toBe(false);
  });
});
