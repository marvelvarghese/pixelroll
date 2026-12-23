import { describe, expect, it } from "vitest";
import { PixelRoll, PixelRollError } from "../index.js";

function client(respond: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => (calls.push({ url, init }), respond(url, init))) as unknown as typeof fetch;
  return { pr: new PixelRoll({ baseUrl: "https://api.test/", auth: { kind: "bearer", token: "tok" }, fetch: fetchImpl }), calls };
}

describe("photos client", () => {
  it("uploads the file as the raw body, with its type, name and capture time", async () => {
    const { pr, calls } = client(() => Response.json({ data: { asset: { id: "ast_1" }, duplicate: false } }, { status: 201 }));
    const out = await pr.photos.upload("org_1", "lib_1", new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }), { filename: "a.jpg", takenAt: "2023-05-01T10:00:00Z" });
    expect(out.asset.id).toBe("ast_1");
    const h = new Headers(calls[0]!.init.headers);
    expect(calls[0]!.url).toBe("https://api.test/v1/organizations/org_1/photos/libraries/lib_1/assets");
    expect(h.get("content-type")).toBe("image/jpeg");
    expect(h.get("authorization")).toBe("Bearer tok");
    expect(h.get("x-pixelroll-filename")).toBe("a.jpg");
    expect(calls[0]!.init.body).toBeInstanceOf(Blob);
  });

  it("throws a typed error from a raw call", async () => {
    const { pr } = client(() => Response.json({ error: { code: "no_connections", message: "Add a storage connection", details: {}, requestId: "r" } }, { status: 409 }));
    await expect(pr.photos.upload("org_1", "lib_1", new Blob(["x"], { type: "image/jpeg" }))).rejects.toMatchObject({ status: 409, code: "no_connections" });
    await expect(pr.photos.file("org_1", "ast_1", "thumbnail")).rejects.toBeInstanceOf(PixelRollError);
  });

  it("pages a bucket with its cursor", async () => {
    const { pr, calls } = client(() => Response.json({ data: [], meta: { requestId: "r", cursor: "123" } }));
    const page = await pr.photos.bucket("org_1", "lib_1", "2023-05", "999");
    expect(page.meta.cursor).toBe("123");
    expect(calls[0]!.url).toBe("https://api.test/v1/organizations/org_1/photos/libraries/lib_1/buckets/2023-05?cursor=999");
  });

  it("sends a name in any language, and a live photo's video", async () => {
    const { pr, calls } = client(() => Response.json({ data: { asset: { id: "ast_1" }, duplicate: false } }, { status: 201 }));
    await pr.photos.upload("org_1", "lib_1", new Blob(["x"], { type: "image/heic" }), { filename: "\u5bcc\u58eb\u5c71.heic", liveVideoId: "ast_2" });
    const h = new Headers(calls[0]!.init.headers);
    expect(decodeURIComponent(h.get("x-pixelroll-filename")!)).toBe("\u5bcc\u58eb\u5c71.heic");
    expect(h.get("x-pixelroll-live-video")).toBe("ast_2");
  });

  it("reads and retries jobs, and inspects a file", async () => {
    const { pr, calls } = client(() => Response.json({ data: { started: 1, more: false } }));
    await pr.photos.jobs("org_1", "lib_1");
    expect(await pr.photos.retryJobs("org_1", { assetIds: ["ast_1"] })).toEqual({ started: 1, more: false });
    await pr.photos.inspect("org_1", new Blob(["x"]), "a.dng");
    await pr.photos.asset("org_1", "ast_1");
    expect(calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)).toEqual([
      "GET /v1/organizations/org_1/photos/jobs?library=lib_1", "POST /v1/organizations/org_1/photos/jobs:retry", "POST /v1/organizations/org_1/photos/assets:inspect", "GET /v1/organizations/org_1/photos/assets/ast_1",
    ]);
  });
});
