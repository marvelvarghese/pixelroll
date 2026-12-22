import { handleBench, handleThumb, percentile, parseSize, type ThumbDeps } from "@photos-worker/thumbs";
import type { Env } from "@photos-worker/env";

function memCache() {
  const store = new Map<string, Response>();
  return {
    store,
    match: async (k: RequestInfo | URL) => store.get(String(k instanceof Request ? k.url : k))?.clone(),
    put: async (k: RequestInfo | URL, r: Response) => void store.set(String(k instanceof Request ? k.url : k), r),
  } as unknown as Pick<Cache, "match" | "put"> & { store: Map<string, Response> };
}

function images(): ImagesBinding {
  return {
    input: () => ({
      transform: () => ({
        output: async () => ({ response: () => new Response(new Uint8Array(1234)), contentType: () => "image/webp" }),
      }),
    }),
  } as unknown as ImagesBinding;
}

function deps(cache = memCache(), sources: string[] = []): ThumbDeps {
  let t = 0;
  return {
    cache,
    fetchSource: async (url) => (sources.push(url), new Response(new Uint8Array(10))),
    now: () => (t += 5),
  };
}

const env = { ENVIRONMENT: "test", IMAGES: images() } as Env;

describe("thumbnail spike", () => {
  it("misses, then hits the cache", async () => {
    const d = deps();
    const first = await handleThumb(env, "org_1", 1, "250", "r", d);
    expect(first.headers.get("x-pixelroll-cache")).toBe("miss");
    expect(first.headers.get("content-type")).toBe("image/webp");
    expect(first.headers.get("server-timing")).toMatch(/source;dur=\d+, transform;dur=\d+/);
    const second = await handleThumb(env, "org_1", 1, "250", "r", d);
    expect(second.headers.get("x-pixelroll-cache")).toBe("hit");
  });

  it("keys the cache by org, so one org never reads another's thumbnail", async () => {
    const cache = memCache();
    await handleThumb(env, "org_1", 1, "250", "r", deps(cache));
    const other = await handleThumb(env, "org_2", 1, "250", "r", deps(cache));
    expect(other.headers.get("x-pixelroll-cache")).toBe("miss");
  });

  it("refuses sizes outside the ladder", async () => {
    expect((await handleThumb(env, "o", 1, "999", "r", deps())).status).toBe(400);
    expect(parseSize(null)).toBe(250);
  });

  it("502s when Images is not bound", async () => {
    const res = await handleThumb({ ENVIRONMENT: "t" } as Env, "o", 1, "250", "r", deps());
    expect(res.status).toBe(502);
  });

  it("benchmarks a cold pass and a warm pass", async () => {
    const res = await handleBench(env, "org_1", { count: 4, size: 250 }, "r", deps());
    const body = (await res.json()) as { data: { count: number; cold: { total: { n: number } }; warm: { cacheHits: number } } };
    expect(body.data.count).toBe(4);
    expect(body.data.cold.total.n).toBe(4);
    expect(body.data.warm.cacheHits).toBe(4);
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNull();
  });
});
