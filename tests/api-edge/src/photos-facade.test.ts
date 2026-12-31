import { handlePhotosRoute, handleShareRoute, isPhotosRoute, isShareRoute, uploadOptions } from "@api-edge/photos-facade";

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
    expect(isPhotosRoute("/v1/organizations/org_1/immich-servers")).toBe(true);
    expect(isPhotosRoute("/v1/organizations/org_1/immich-serversx")).toBe(false);
  });

  it("does not match other org routes or look-alikes", () => {
    expect(isPhotosRoute("/v1/organizations/org_1/projects")).toBe(false);
    expect(isPhotosRoute("/v1/organizations/org_1/photosx")).toBe(false);
    expect(isPhotosRoute("/v1/organizations/org_1/storagebox")).toBe(false);
    expect(isPhotosRoute("/v1/photos/health")).toBe(false);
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

  it("forwards /immich-servers to immich-gateway-worker", async () => {
    const gw = createFakeFetcher();
    const env = createEnv({ IMMICH_GATEWAY_WORKER: gw.fetcher });
    const path = "/v1/organizations/org_1/immich-servers";
    await handlePhotosRoute(req(path), env as never, "req_1", path);
    expect(gw.calls[0]!.url).toBe(`https://immich-gateway.internal${path}`);
  });

  it("does not pass on what only the Immich gateway may say", async () => {
    const photos = createFakeFetcher();
    const env = createEnv({ PHOTOS_WORKER: photos.fetcher });
    const path = "/v1/organizations/org_1/photos/albums";
    const r = req(path);
    const from = new Request(r.url, { headers: { ...Object.fromEntries(new Headers(r.headers)), "x-photos-libraries": "lib_01JFQ8Y0Z2K5N7R9T1V3X5Z7B9" } });
    await handlePhotosRoute(from, env as never, "req_1", path);
    expect(new Headers(photos.calls[0]!.init.headers).has("x-photos-libraries")).toBe(false);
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


  it("refuses methods outside the surface", async () => {
    const path = "/v1/organizations/org_1/photos/health";
    const res = await handlePhotosRoute(req(path, "OPTIONS"), createEnv() as never, "req_1", path);
    expect(res.status).toBe(405);
  });
});

describe("whether photos are stored as they should be", () => {
  const ask = () => new Request("https://edge.test/v1/organizations/org_1/photos/assets:prove", { method: "POST", headers: { authorization: "Bearer sps_ses_test", "idempotency-key": "the-same-key-twice" }, body: "{}" });
  const kv = () => {
    const kept = new Map<string, string>();
    return { kept, binding: { get: async (k: string) => kept.get(k) ?? null, put: async (k: string, v: string) => void kept.set(k, v) } };
  };

  it("is found out each time it is asked, with one key too", async () => {
    const store = kv();
    const { fetcher, calls } = createFakeFetcher(Response.json({ data: { proofs: [] } }, { headers: { "cache-control": "no-store" } }));
    const env = createEnv({ PHOTOS_WORKER: fetcher, IDEMPOTENCY_KV: store.binding });
    for (let i = 0; i < 2; i++) expect((await handlePhotosRoute(ask(), env as never, "req_1", new URL(ask().url).pathname)).status).toBe(200);
    expect(calls).toHaveLength(2);
    expect([...store.kept.keys()].filter((k) => k.startsWith("idem:"))).toEqual([]);
  });

  it("is asked 30 times a minute at most, however it is written, and other requests go on", async () => {
    const env = createEnv({ IDEMPOTENCY_KV: kv().binding }) as never;
    const send = (path: string) => handlePhotosRoute(new Request(`https://edge.test${path}`, { method: "POST", headers: { authorization: "Bearer sps_ses_test" }, body: "{}" }), env, "req_1", path);
    const at: number[] = [];
    for (let i = 0; i < 31; i++) at.push((await send(`/v1/organizations/org_1/photos/assets${i % 2 ? ":" : "%3A"}prove`)).status);
    expect(at.slice(0, 30).every((x) => x === 200)).toBe(true);
    expect(at[30]).toBe(429);
    expect((await send("/v1/organizations/org_1/photos/search")).status).toBe(200);
  });
});

describe("photos files through the edge", () => {
  it("passes on what an upload says about its file, and nothing a caller invents", async () => {
    const { fetcher, calls } = createFakeFetcher();
    const sent = { "content-type": "image/jpeg", "x-pixelroll-filename": "a.jpg", "x-pixelroll-taken-at": "2023-05-01T10:00:00Z", "x-pixelroll-live-video": "ast_1", "x-pixelroll-folder": "Trips" };
    const r = new Request("https://edge.test/v1/organizations/org_1/photos/libraries/lib_1/assets", { method: "POST", body: "x", headers: { ...sent, authorization: "Bearer sps_ses_test", "x-actor-subject-id": "usr_evil", "x-internal-actor": "photos-worker" } });
    await handlePhotosRoute(r, createEnv({ PHOTOS_WORKER: fetcher }) as never, "req_1", new URL(r.url).pathname);
    const got = new Headers(calls[0]!.init.headers);
    for (const [k, v] of Object.entries(sent)) expect(got.get(k)).toBe(v);
    expect(got.get("x-actor-subject-id")).toBe("usr_abc123");
    expect(got.get("x-internal-actor")).toBeNull();
  });

  it("passes the resumable-upload draft on in both directions, HEAD and PATCH included", async () => {
    const said = { "upload-complete": "?0", "upload-offset": "100", "upload-limit": "max-append-size=99614720" };
    const { fetcher, calls } = createFakeFetcher(new Response(null, { status: 204, headers: said }));
    const env = createEnv({ PHOTOS_WORKER: fetcher }) as never;
    const url = "https://edge.test/v1/organizations/org_1/photos/uploads/ups_1";
    const sent = { "content-type": "application/partial-upload", "upload-offset": "0", "upload-complete": "?0", "upload-length": "500", "upload-draft-interop-version": "11", "repr-digest": "sha=:x:" };
    const headers = { ...sent, authorization: "Bearer sps_ses_test", "x-photos-libraries": "lib_1" };
    for (const method of ["PATCH", "HEAD"]) {
      const res = await handlePhotosRoute(new Request(url, { method, headers, ...(method === "PATCH" ? { body: "x" } : {}) }), env, "req_1", new URL(url).pathname);
      expect([res.status, ...Object.keys(said).map((k) => res.headers.get(k))]).toEqual([204, ...Object.values(said)]);
      const { init } = calls.at(-1)!;
      expect([init.method, init.body !== undefined]).toEqual([method, method === "PATCH"]);
      const got = new Headers(init.headers);
      for (const [k, v] of Object.entries(sent)) expect(got.get(k)).toBe(v);
      // Which libraries an Immich server shows is the gateway's to say.
      expect(got.get("x-photos-libraries")).toBeNull();
    }
  });

  it("says what may be sent where files go, and leaves a browser's preflight to CORS", () => {
    const ask = (path: string, headers: Record<string, string> = {}, method = "OPTIONS") => uploadOptions(new Request(`https://edge.test${path}`, { method, headers }), path);
    const target = "/v1/organizations/org_1/photos/libraries/lib_1/assets";
    expect(ask(target)!.headers.get("upload-limit")).toBe("min-size=1, max-append-size=99614720");
    expect(ask(target)!.headers.get("accept-patch")).toBe("application/partial-upload");
    expect(ask(target, { "access-control-request-method": "POST" })).toBeNull();
    expect(ask(target, {}, "GET")).toBeNull();
    expect(ask("/v1/organizations/org_1/photos/assets")).toBeNull();
  });

  it("passes a range on, and the 206 back", async () => {
    const { fetcher, calls } = createFakeFetcher(new Response("ftyp", { status: 206, headers: { "content-range": "bytes 4-7/100" } }));
    const r = new Request("https://edge.test/v1/organizations/org_1/photos/assets/ast_1/playback", { headers: { authorization: "Bearer sps_ses_test", range: "bytes=4-7" } });
    const res = await handlePhotosRoute(r, createEnv({ PHOTOS_WORKER: fetcher }) as never, "req_1", new URL(r.url).pathname);
    expect(new Headers(calls[0]!.init.headers).get("range")).toBe("bytes=4-7");
    expect([res.status, res.headers.get("content-range")]).toEqual([206, "bytes 4-7/100"]);
  });
});

describe("the storage hub's internal routes", () => {
  const INTERNAL = "/v1/internal/tenants/ten_1/connections/con_1/objects?path=x";
  it("are not reached from outside, by their path, a way round it, or a header", async () => {
    for (const p of [INTERNAL, "/v1/organizations/org_1/storage/../../../internal/tenants/ten_1/connections/con_1/objects", "/v1/organizations/org_1/storage/%2e%2e/%2e%2e/%2e%2e/internal/tenants/ten_1/connections/con_1/objects"]) {
      const { pathname } = new URL(p, "https://edge.test");
      expect([isPhotosRoute(pathname), isShareRoute(pathname)]).toEqual([false, false]);
    }
    const { fetcher, calls } = createFakeFetcher();
    const r = req("/v1/organizations/org_1/storage/health", "DELETE");
    r.headers.set("x-internal-actor", "photos-worker");
    await handlePhotosRoute(r, createEnv({ STORAGE_HUB_WORKER: fetcher }) as never, "req_1", new URL(r.url).pathname);
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]!.init.headers).get("x-internal-actor")).toBeNull();
  });
});

describe("photos-worker's internal routes", () => {
  it("are not reached from outside, by their path, a way round it, or a header", async () => {
    const internal = `internal/organizations/org_${"0".repeat(32)}/members/usr_1`;
    for (const end of [":ended", "/sharing"]) {
      for (const p of [`/v1/${internal}${end}`, `/v1/organizations/org_1/photos/../../../${internal}${end}`, `/v1/organizations/org_1/photos/%2e%2e/%2e%2e/%2e%2e/${internal}${end}`, `/v1/public/photos/shares/../../../${internal}${end}`]) {
        const { pathname } = new URL(p, "https://edge.test");
        expect([p, isPhotosRoute(pathname), isShareRoute(pathname)]).toEqual([p, false, false]);
      }
    }
    const { fetcher, calls } = createFakeFetcher();
    const r = req("/v1/organizations/org_1/photos/tenants/current", "GET");
    r.headers.set("x-internal-actor", "membership-worker");
    await handlePhotosRoute(r, createEnv({ PHOTOS_WORKER: fetcher }) as never, "req_1", new URL(r.url).pathname);
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]!.init.headers).get("x-internal-actor")).toBeNull();
  });
});

describe("the Immich gateway's internal routes", () => {
  const ENDED = "internal/organizations/org_1/members/usr_1:ended";
  it("are not reached from outside, by their path, a way round it, or a header", async () => {
    const from = "/v1/organizations/org_1/immich-servers";
    const env = (fetcher: Fetcher) => createEnv({ IMMICH_GATEWAY_WORKER: fetcher, PHOTOS_WORKER: fetcher, STORAGE_HUB_WORKER: fetcher }) as never;
    // As the edge sees them once the URL is read: these lead there, and are no route of the facade.
    for (const p of [`/v1/${ENDED}`, `${from}/../../../${ENDED}`, `${from}/%2e%2e/%2e%2e/%2E%2e/${ENDED}`, `${from}\\..\\..\\..\\${ENDED}`]) {
      const { pathname } = new URL(p, "https://edge.test");
      expect([p, pathname, isPhotosRoute(pathname), isShareRoute(pathname)]).toEqual([p, `/v1/${ENDED}`, false, false]);
    }
    // These stay under the servers, and are passed on as they are: never as the internal path.
    for (const p of [`${from}/..%2f..%2f..%2f${ENDED}`, `${from}//v1/${ENDED}`, `${from}/%252e%252e/%252e%252e/${ENDED}`]) {
      const { fetcher, calls } = createFakeFetcher();
      const r = new Request(new URL(p, "https://edge.test"), { method: "POST", headers: { authorization: "Bearer sps_ses_test", "x-internal-actor": "membership-worker" } });
      const { pathname } = new URL(r.url);
      expect([p, isPhotosRoute(pathname)]).toEqual([p, true]);
      await handlePhotosRoute(r, env(fetcher), "req_1", pathname);
      expect([p, calls.length, new URL(calls[0]!.url).hostname, new URL(calls[0]!.url).pathname.startsWith("/v1/internal")]).toEqual([p, 1, "immich-gateway.internal", false]);
      // The gateway answers it only to membership-worker, and never where someone is acting.
      const got = new Headers(calls[0]!.init.headers);
      expect([got.get("x-internal-actor"), got.get("x-actor-subject-id")]).toEqual([null, "usr_abc123"]);
    }
  });
});

describe("a shared link's visitor", () => {
  const visitor = (rest: string, init: RequestInit = {}) => new Request(`https://edge.test/v1/public/photos/shares/${"k".repeat(43)}${rest}`, init);

  it("needs no session, and cannot say who they are", async () => {
    const { fetcher, calls } = createFakeFetcher();
    const r = visitor("/assets?cursor=1", { headers: { authorization: "Bearer whatever", cookie: "s=1", "x-actor-subject-id": "usr_evil", "x-internal-actor": "photos-worker", "x-share-pass": "p" } });
    const res = await handleShareRoute(r, createEnv({ PHOTOS_WORKER: fetcher, IDENTITY_WORKER: createThrowingFetcher() }) as never, "req_1", new URL(r.url).pathname);
    expect(res.status).toBe(200);
    expect(calls[0]!.url).toBe(`https://photos.internal/v1/public/photos/shares/${"k".repeat(43)}/assets?cursor=1`);
    expect([...new Headers(calls[0]!.init.headers).keys()].sort()).toEqual(["x-request-id", "x-share-pass"]);
  });

  it("is limited by address, whatever token they make up", async () => {
    const env = createEnv() as never;
    const ask = (n: number, ip: string) => handleShareRoute(visitor("", { headers: { authorization: `Bearer made-up-${n}`, "CF-Connecting-IP": ip } }), env, "req_1", "/v1/public/photos/shares/x");
    const statuses: number[] = [];
    for (let i = 0; i < 310; i++) statuses.push((await ask(i, "203.0.113.9")).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect((await ask(1, "203.0.113.10")).status).toBe(200);
  });

  it("reaches nothing else, and changes nothing with PUT or DELETE", async () => {
    expect(isShareRoute("/v1/public/photos/shares/abc/assets")).toBe(true);
    for (const p of ["/v1/public/photos/shares", "/v1/public/photos/jobs", "/v1/organizations/org_1/photos/albums"]) expect(isShareRoute(p)).toBe(false);
    expect(isPhotosRoute("/v1/public/photos/shares/abc")).toBe(false);
    const r = visitor("", { method: "DELETE" });
    expect((await handleShareRoute(r, createEnv() as never, "req_1", new URL(r.url).pathname)).status).toBe(405);
  });
});
