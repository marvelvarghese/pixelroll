import { isPhotosRoute, isSpikeRoute, handlePhotosRoute } from "@api-edge/photos-facade";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function createFakeFetcher(
  response: Response = Response.json({ data: { settings: [] }, meta: { requestId: "req_test", cursor: null } }),
): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init: init ?? {} });
      return Promise.resolve(response.clone());
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function createThrowingFetcher(): Fetcher {
  return {
    fetch(): Promise<Response> {
      return Promise.reject(new Error("connection refused"));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

function createSessionFetcher(userId: string): { fetcher: Fetcher; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetcher = {
    fetch(input: string | Request | URL, init?: RequestInit): Promise<Response> {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init: init ?? {} });
      if (url.includes("/v1/auth/resolve")) {
        return Promise.resolve(
          Response.json({
            data: { actor: { actorType: "user", actorId: userId, email: "user@test.com" }, session: { id: "ses_abc" }, user: { id: userId, email: "user@test.com", displayName: "Test" } },
            meta: { requestId: "req_inner", cursor: null },
          }),
        );
      }
      return Promise.resolve(Response.json({ data: { settings: [] }, meta: { requestId: "req_test", cursor: null } }));
    },
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
  return { fetcher, calls };
}

function createEnv(overrides?: Record<string, unknown>) {
  const { fetcher: identityFetcher } = createSessionFetcher("usr_abc123");
  return {
    IDENTITY_WORKER: identityFetcher,
    PHOTOS_WORKER: createFakeFetcher().fetcher,
    STORAGE_HUB_WORKER: createFakeFetcher().fetcher,
    ENVIRONMENT: "test",
    ...overrides,
  };
}

function req(path: string, method = "GET", auth = true): Request {
  const headers = new Headers();
  if (auth) headers.set("authorization", "Bearer sps_ses_test");
  return new Request(`https://edge.test${path}`, { method, headers });
}

describe("photos facade: matching", () => {
  it("matches the photos and storage surfaces of an org", () => {
    expect(isPhotosRoute("/v1/organizations/org_1/photos/health")).toBe(true);
    expect(isPhotosRoute("/v1/organizations/org_1/photos")).toBe(true);
    expect(isPhotosRoute("/v1/organizations/org_1/storage/health")).toBe(true);
    expect(isPhotosRoute("/v1/organizations/org_1/storage/connections/con_1")).toBe(true);
  });

  it("does not match other org routes or look-alikes", () => {
    expect(isPhotosRoute("/v1/organizations/org_1/projects")).toBe(false);
    expect(isPhotosRoute("/v1/organizations/org_1/photosx")).toBe(false);
    expect(isPhotosRoute("/v1/organizations/org_1/storagebox")).toBe(false);
    expect(isPhotosRoute("/v1/photos/health")).toBe(false);
  });

  it("recognises spike routes", () => {
    expect(isSpikeRoute("/v1/organizations/org_1/photos/spike/pipeline")).toBe(true);
    expect(isSpikeRoute("/v1/organizations/org_1/photos/health")).toBe(false);
    expect(isSpikeRoute("/v1/organizations/org_1/storage/spike/copies")).toBe(true);
  });
});

describe("photos facade: forwarding", () => {
  it("refuses an unauthenticated request", async () => {
    const env = createEnv();
    const res = await handlePhotosRoute(req("/v1/organizations/org_1/photos/health", "GET", false), env as never, "req_1", "/v1/organizations/org_1/photos/health");
    expect(res.status).toBe(401);
  });

  it("forwards /photos to photos-worker with the actor", async () => {
    const photos = createFakeFetcher();
    const env = createEnv({ PHOTOS_WORKER: photos.fetcher });
    const path = "/v1/organizations/org_1/photos/health";
    const res = await handlePhotosRoute(req(path), env as never, "req_1", path);
    expect(res.status).toBe(200);
    expect(photos.calls).toHaveLength(1);
    expect(photos.calls[0]!.url).toBe(`https://photos.internal${path}`);
    expect(new Headers(photos.calls[0]!.init.headers).get("x-actor-subject-id")).toBe("usr_abc123");
  });

  it("forwards /storage to storage-hub-worker", async () => {
    const photos = createFakeFetcher();
    const hub = createFakeFetcher();
    const env = createEnv({ PHOTOS_WORKER: photos.fetcher, STORAGE_HUB_WORKER: hub.fetcher });
    const path = "/v1/organizations/org_1/storage/health";
    await handlePhotosRoute(req(path), env as never, "req_1", path);
    expect(hub.calls).toHaveLength(1);
    expect(photos.calls).toHaveLength(0);
  });

  it("answers 503 when the worker is not bound", async () => {
    const env = createEnv({ PHOTOS_WORKER: undefined });
    const path = "/v1/organizations/org_1/photos/health";
    const res = await handlePhotosRoute(req(path), env as never, "req_1", path);
    expect(res.status).toBe(503);
  });

  it("answers 503 when the worker throws", async () => {
    const env = createEnv({ PHOTOS_WORKER: createThrowingFetcher() });
    const path = "/v1/organizations/org_1/photos/health";
    const res = await handlePhotosRoute(req(path), env as never, "req_1", path);
    expect(res.status).toBe(503);
  });

  it("hides spike routes unless PHOTOS_SPIKE is true", async () => {
    const path = "/v1/organizations/org_1/photos/spike/pipeline";
    const off = await handlePhotosRoute(req(path, "POST"), createEnv() as never, "req_1", path);
    expect(off.status).toBe(404);
    const on = await handlePhotosRoute(req(path, "POST"), createEnv({ PHOTOS_SPIKE: "true" }) as never, "req_2", path);
    expect(on.status).toBe(200);
  });

  it("refuses methods outside the surface", async () => {
    const path = "/v1/organizations/org_1/photos/health";
    const res = await handlePhotosRoute(req(path, "OPTIONS"), createEnv() as never, "req_1", path);
    expect(res.status).toBe(405);
  });
});
