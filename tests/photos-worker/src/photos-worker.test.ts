import { route } from "@photos-worker/router";
import { AssetPipeline } from "@photos-worker/pipeline";
import { route as hubRoute } from "@storage-hub-worker/router";
import type { Env } from "@photos-worker/env";

const ORG = "org_1";

function d1(ok = true): D1Database {
  return {
    prepare() {
      return { first: () => (ok ? Promise.resolve({ one: 1 }) : Promise.reject(new Error("D1 down"))) };
    },
  } as unknown as D1Database;
}

function images(): ImagesBinding {
  return { info: () => Promise.resolve({ format: "image/png", fileSize: 70, width: 1, height: 1 }) } as unknown as ImagesBinding;
}

/** Membership answers: the actor is a member of `orgs`. */
function membership(orgs: string[] = [ORG]): Fetcher {
  return {
    fetch: async (_url: string, init?: RequestInit) => {
      const { orgId } = JSON.parse(String(init?.body)) as { orgId: string };
      const memberships = orgs.includes(orgId) ? [{ kind: "role_assignment", role: "owner", scope: { kind: "organization", orgId } }] : [];
      return Response.json({ data: { memberships } });
    },
  } as unknown as Fetcher;
}

function hubEnv() {
  return { ENVIRONMENT: "test", DB_CONTROL: d1(), MEMBERSHIP_WORKER: membership() };
}

function hubFetcher(): Fetcher {
  return { fetch: (input: string, init?: RequestInit) => hubRoute(new Request(input, init), hubEnv()) } as unknown as Fetcher;
}

function fullEnv(overrides: { [K in keyof Env]?: Env[K] | undefined } = {}): Env {
  return <Env>{
    ENVIRONMENT: "test",
    DB_CONTROL: d1(),
    DB_IDX_00: d1(),
    DB_IDX_01: d1(),
    DB_IDX_02: d1(),
    DB_IDX_03: d1(),
    IMAGES: images(),
    MEDIA: { input: () => ({}) } as unknown as MediaBinding,
    ASSET_PIPELINE: {} as Workflow,
    STORAGE_HUB_WORKER: hubFetcher(),
    MEMBERSHIP_WORKER: membership(),
    ...overrides,
  };
}

function req(path: string, method = "GET", actor = true): Request {
  const headers = new Headers({ "x-request-id": "req_t" });
  if (actor) headers.set("x-actor-subject-id", "usr_1");
  return new Request(`https://photos.internal${path}`, { method, headers });
}

type Health = { data: { status: string; checks: { indexShards: { ok: boolean }[]; [k: string]: unknown } } };

describe("photos-worker health", () => {
  it("answers internal liveness without an actor", async () => {
    expect((await route(req("/health", "GET", false), fullEnv())).status).toBe(200);
  });

  it("refuses org routes without an actor", async () => {
    expect((await route(req(`/v1/organizations/${ORG}/photos/health`, "GET", false), fullEnv())).status).toBe(401);
  });

  it("answers 404 to someone who is not a member of the org", async () => {
    const res = await route(req(`/v1/organizations/org_other/photos/health`), fullEnv());
    expect(res.status).toBe(404);
  });

  it("reports ok with the control shard, all four index shards and every binding", async () => {
    const res = await route(req(`/v1/organizations/${ORG}/photos/health`), fullEnv());
    const body = (await res.json()) as Health;
    expect(body.data.status).toBe("ok");
    expect(body.data.checks.indexShards).toHaveLength(4);
    expect(body.data.checks.indexShards.every((s) => s.ok)).toBe(true);
  });

  it("reports degraded when one index shard is down or unbound", async () => {
    const res = await route(req(`/v1/organizations/${ORG}/photos/health`), fullEnv({ DB_IDX_02: d1(false), DB_IDX_03: undefined }));
    const body = (await res.json()) as Health;
    expect(body.data.status).toBe("degraded");
    expect(body.data.checks.indexShards.map((s) => s.ok)).toEqual([true, true, false, false]);
  });

  it("has no spike routes left", async () => {
    expect((await route(req(`/v1/organizations/${ORG}/photos/spike/pipeline`, "POST"), fullEnv())).status).toBe(404);
  });

  it("runs the pipeline's control-shard step", async () => {
    const pipeline = new AssetPipeline({} as never, fullEnv() as never);
    const out = await pipeline.run(
      { payload: { org: ORG, requestedBy: "usr_1" }, timestamp: new Date(), instanceId: "wf_1" } as never,
      { do: (_name: string, fn: () => Promise<unknown>) => fn() } as never,
    );
    expect(out.control.ok).toBe(true);
  });
});

describe("storage-hub-worker", () => {
  it("refuses callers that are neither the edge nor an internal worker", async () => {
    expect((await hubRoute(new Request(`https://h/v1/organizations/${ORG}/storage/health`), hubEnv())).status).toBe(401);
  });

  it("answers storage health to a member, through the edge", async () => {
    const res = await hubRoute(new Request(`https://h/v1/organizations/${ORG}/storage/health`, { headers: { "x-actor-subject-id": "usr_1" } }), hubEnv());
    expect(((await res.json()) as { data: { status: string } }).data.status).toBe("ok");
  });

  it("answers 404 to a non-member", async () => {
    const res = await hubRoute(new Request(`https://h/v1/organizations/org_x/storage/health`, { headers: { "x-actor-subject-id": "usr_1" } }), hubEnv());
    expect(res.status).toBe(404);
  });

  it("reports degraded without its control shard", async () => {
    const res = await hubRoute(new Request(`https://h/v1/organizations/${ORG}/storage/health`, { headers: { "x-internal-actor": "photos-worker" } }), { ENVIRONMENT: "test", MEMBERSHIP_WORKER: membership() });
    expect(((await res.json()) as { data: { status: string } }).data.status).toBe("degraded");
  });
});
