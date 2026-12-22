import { route } from "@photos-worker/router";
import { AssetPipeline } from "@photos-worker/pipeline";
import { route as hubRoute } from "@storage-hub-worker/router";
import type { Env } from "@photos-worker/env";

const ORG = "org_1";

function d1(ok = true): D1Database {
  return {
    prepare() {
      return {
        first: () => (ok ? Promise.resolve({ one: 1 }) : Promise.reject(new Error("D1 down"))),
      };
    },
  } as unknown as D1Database;
}

function images(): ImagesBinding {
  return { info: () => Promise.resolve({ format: "image/png", fileSize: 70, width: 1, height: 1 }) } as unknown as ImagesBinding;
}

function hubFetcher(): Fetcher {
  return {
    fetch: (input: string, init?: RequestInit) => hubRoute(new Request(input, init), { ENVIRONMENT: "test" }),
  } as unknown as Fetcher;
}

function workflow(): Workflow & { created: unknown[] } {
  const created: unknown[] = [];
  return {
    created,
    create: (opts: { params: unknown }) => {
      created.push(opts.params);
      return Promise.resolve({ id: "wf_1", status: () => Promise.resolve({ status: "queued" }) });
    },
    get: (id: string) =>
      id === "wf_1"
        ? Promise.resolve({ id, status: () => Promise.resolve({ status: "complete" }) })
        : Promise.reject(new Error("not found")),
  } as unknown as Workflow & { created: unknown[] };
}

function fullEnv(overrides: { [K in keyof Env]?: Env[K] | undefined } = {}): Env {
  return <Env>{
    ENVIRONMENT: "test",
    DB_IDX_00: d1(),
    IMAGES: images(),
    MEDIA: { input: () => ({}) } as unknown as MediaBinding,
    ASSET_PIPELINE: workflow(),
    STORAGE_HUB_WORKER: hubFetcher(),
    ...overrides,
  };
}

function req(path: string, method = "GET", actor = true): Request {
  const headers = new Headers({ "x-request-id": "req_t" });
  if (actor) headers.set("x-actor-subject-id", "usr_1");
  return new Request(`https://photos.internal${path}`, { method, headers });
}

describe("photos-worker health", () => {
  it("answers internal liveness without an actor", async () => {
    const res = await route(req("/health", "GET", false), fullEnv());
    expect(res.status).toBe(200);
  });

  it("refuses org routes without an actor", async () => {
    const res = await route(req(`/v1/organizations/${ORG}/photos/health`, "GET", false), fullEnv());
    expect(res.status).toBe(401);
  });

  it("reports ok when every binding answers", async () => {
    const res = await route(req(`/v1/organizations/${ORG}/photos/health`), fullEnv());
    const body = (await res.json()) as { data: { status: string; checks: Record<string, { ok: boolean }> } };
    expect(res.status).toBe(200);
    expect(body.data.status).toBe("ok");
    for (const check of Object.values(body.data.checks)) expect(check.ok).toBe(true);
  });

  it("reports degraded and names the failing check", async () => {
    const res = await route(req(`/v1/organizations/${ORG}/photos/health`), fullEnv({ DB_IDX_00: d1(false), IMAGES: undefined }));
    const body = (await res.json()) as { data: { status: string; checks: Record<string, { ok: boolean; bound: boolean }> } };
    expect(body.data.status).toBe("degraded");
    expect(body.data.checks.indexShard).toMatchObject({ bound: true, ok: false });
    expect(body.data.checks.images).toMatchObject({ bound: false, ok: false });
    expect(body.data.checks.storageHub!.ok).toBe(true);
  });
});

describe("photos-worker spike pipeline", () => {
  it("starts a pipeline instance for the org and actor", async () => {
    const wf = workflow();
    const res = await route(req(`/v1/organizations/${ORG}/photos/spike/pipeline`, "POST"), fullEnv({ ASSET_PIPELINE: wf }));
    expect(res.status).toBe(201);
    expect(wf.created).toEqual([{ org: ORG, requestedBy: "usr_1" }]);
  });

  it("reads an instance's status, and 404s an unknown one", async () => {
    const ok = await route(req(`/v1/organizations/${ORG}/photos/spike/pipeline/wf_1`), fullEnv());
    expect(ok.status).toBe(200);
    const missing = await route(req(`/v1/organizations/${ORG}/photos/spike/pipeline/wf_2`), fullEnv());
    expect(missing.status).toBe(404);
  });

  it("refuses a malformed instance id", async () => {
    const res = await route(req(`/v1/organizations/${ORG}/photos/spike/pipeline/${"x".repeat(80)}`), fullEnv());
    expect(res.status).toBe(400);
  });

  it("runs both probe steps", async () => {
    const steps: string[] = [];
    const pipeline = new AssetPipeline({} as never, fullEnv() as never);
    const out = await pipeline.run(
      { payload: { org: ORG, requestedBy: "usr_1" }, timestamp: new Date(), instanceId: "wf_1" } as never,
      { do: (name: string, fn: () => Promise<unknown>) => (steps.push(name), fn()) } as never,
    );
    expect(steps).toEqual(["probe index shard", "probe images binding"]);
    expect(out.shard.ok).toBe(true);
    expect(out.images.ok).toBe(true);
  });
});

describe("storage-hub-worker", () => {
  it("refuses callers that are neither the edge nor an internal worker", async () => {
    const res = await hubRoute(new Request(`https://h/v1/organizations/${ORG}/storage/health`), { ENVIRONMENT: "test" });
    expect(res.status).toBe(401);
  });

  it("answers storage health to the edge", async () => {
    const res = await hubRoute(
      new Request(`https://h/v1/organizations/${ORG}/storage/health`, { headers: { "x-actor-subject-id": "usr_1" } }),
      { ENVIRONMENT: "test" },
    );
    const body = (await res.json()) as { data: { status: string } };
    expect(body.data.status).toBe("ok");
  });
});
