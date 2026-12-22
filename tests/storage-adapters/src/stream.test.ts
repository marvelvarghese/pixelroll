import { AdapterError, partsOf, presignV4, S3Adapter, s3PartBytes, writeStream } from "@saas/storage-adapters";
import { sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeS3, xmlError } from "./fakes/s3";

const MIB = 1024 * 1024;
const cfg = { endpoint: "https://s3.test", bucket: "b", region: "auto", accessKeyId: "AK", secretAccessKey: "secret" };
const type = "video/mp4";
const world = () => {
  const s3 = fakeS3({ bucket: "b", accessKeyId: "AK" });
  return { s3, a: new S3Adapter(cfg, s3.fetchFn) };
};
/** A stream in uneven chunks, as a network gives them. */
const chunky = (body: Uint8Array): ReadableStream<Uint8Array> => {
  let at = 0;
  let step = 1;
  return new ReadableStream({
    pull(ctl) {
      if (at >= body.byteLength) return ctl.close();
      ctl.enqueue(body.subarray(at, at + step));
      at += step;
      step = Math.min(step * 7 + 3, 3_000_001);
    },
  });
};

it("presigns AWS's published example", async () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
  const url = await presignV4({
    method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), expiresIn: 86400, region: "us-east-1", amzDate: "20130524T000000Z",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  });
  expect(new URL(url).searchParams.get("X-Amz-Signature")).toBe("aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
});

it("re-cuts a stream into whole parts", async () => {
  const body = sampleBytes(1000);
  const sizes: number[] = [];
  for await (const p of partsOf(chunky(body), 300)) sizes.push(p.byteLength);
  expect(sizes).toEqual([300, 300, 300, 100]);
});

it("sends a small file in one request and a large one in parts, both proven", async () => {
  const { s3, a } = world();
  const small = sampleBytes(100_000);
  const w = await writeStream(a, "small.mp4", chunky(small), { sizeBytes: small.byteLength, contentType: type });
  expect(w).toMatchObject({ proven: true, stored: { sizeBytes: 100_000 } });
  expect(s3.requests.map((r) => r.method)).toEqual(["PUT"]);
  const big = sampleBytes(20 * MIB + 1);
  const x = await writeStream(a, "big.mp4", chunky(big), { sizeBytes: big.byteLength, contentType: type });
  expect(x).toMatchObject({ proven: true, stored: { sizeBytes: big.byteLength } });
  expect(x.stored.providerChecksum).toMatch(/^[0-9a-f]{32}-3$/);
  expect(Buffer.compare(s3.objects.get("big.mp4")!.body, big)).toBe(0);
});

it.each([[-1], [1]])("leaves no file when a large source is %d bytes off", async (off) => {
  const { s3, a } = world();
  const body = sampleBytes(20 * MIB);
  await expect(writeStream(a, "x.mp4", chunky(body), { sizeBytes: body.byteLength + off, contentType: type })).rejects.toThrow(/the source holds/);
  expect([s3.objects.size, s3.uploads.size]).toEqual([0, 0]);
});

it.each([[-1], [1]])("leaves no file when a small source is %d bytes off", async (off) => {
  const { s3, a } = world();
  await expect(writeStream(a, "x.mp4", chunky(sampleBytes(5000)), { sizeBytes: 5000 + off, contentType: type })).rejects.toThrow(/the source holds/);
  expect(s3.objects.size).toBe(0);
});

it("aborts the upload when a part fails", async () => {
  const s3 = fakeS3({ bucket: "b", accessKeyId: "AK" });
  const a = new S3Adapter(cfg, async (u, i) => (new URL(u).searchParams.get("partNumber") === "2" ? xmlError(503, "SlowDown") : s3.fetchFn(u, i)));
  const err = (await writeStream(a, "x.mp4", chunky(sampleBytes(20 * MIB)), { sizeBytes: 20 * MIB, contentType: type }).catch((e: unknown) => e)) as AdapterError;
  expect(err.code).toBe("throttled");
  expect([s3.objects.size, s3.uploads.size]).toEqual([0, 0]);
});

it("treats an error inside a 200 answer to complete as a failure", async () => {
  const s3 = fakeS3({ bucket: "b", accessKeyId: "AK" });
  const a = new S3Adapter(cfg, async (u, i) => (i?.method === "POST" && new URL(u).searchParams.has("uploadId") ? new Response("<Error><Code>InternalError</Code></Error>") : s3.fetchFn(u, i)));
  await expect(writeStream(a, "x.mp4", chunky(sampleBytes(20 * MIB)), { sizeBytes: 20 * MIB, contentType: type })).rejects.toThrow(/InternalError/);
});

it("does not claim proof when the bucket encrypts with its own keys", async () => {
  // SSE-KMS: the ETag is not an MD5.
  const a = new S3Adapter(cfg, async () => new Response(null, { headers: { etag: '"0123456789abcdef0123456789abcdef"' } }));
  expect((await writeStream(a, "x.mp4", chunky(sampleBytes(10)), { sizeBytes: 10, contentType: type })).proven).toBeNull();
});

it("grows parts for files that would need over 10,000", () => {
  expect(s3PartBytes(1)).toBe(8 * MIB);
  expect(s3PartBytes(78 * 1024 * MIB)).toBe(8 * MIB);
  expect(Math.ceil((500 * 1024 * MIB) / s3PartBytes(500 * 1024 * MIB))).toBeLessThanOrEqual(10_000);
  expect(() => s3PartBytes(700 * 1024 * MIB)).toThrow(RangeError);
});
