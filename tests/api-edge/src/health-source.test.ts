import worker from "@api-edge/index";
import { DEFAULT_SOURCE_URL, licenseUrl, sourceUrl } from "@saas/contracts/source";

// PXO-1: /health names the source of the deployment (AGPL-3.0 §13).

const env = (extra: Record<string, unknown> = {}) => ({ ENVIRONMENT: "test", ...extra }) as never;

describe("api-edge /health source link", () => {
  it("names this repository and the licence by default", async () => {
    const res = await worker.fetch(new Request("https://edge.test/health"), env());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { source: string; license: string };
    expect(body.source).toBe(DEFAULT_SOURCE_URL);
    expect(body.license).toBe("AGPL-3.0-only");
  });

  it("names a fork's own source when SOURCE_URL is set", async () => {
    const res = await worker.fetch(new Request("https://edge.test/health"), env({ SOURCE_URL: "https://git.example.org/me/photos/" }));
    expect(((await res.json()) as { source: string }).source).toBe("https://git.example.org/me/photos");
  });
});

describe("sourceUrl", () => {
  it("ignores an empty value", () => {
    expect(sourceUrl({ SOURCE_URL: "  " })).toBe(DEFAULT_SOURCE_URL);
    expect(sourceUrl(undefined)).toBe(DEFAULT_SOURCE_URL);
  });
  it("links the licence beside a GitHub source", () => {
    expect(licenseUrl(DEFAULT_SOURCE_URL)).toBe(`${DEFAULT_SOURCE_URL}/blob/main/LICENSE`);
    expect(licenseUrl("https://git.example.org/me/photos")).toBe("https://git.example.org/me/photos");
  });
});
