import { handleAgentRoute, isAgentRoute } from "@api-edge/agents-facade";
import type { Env } from "@api-edge/env";

const hub = (answer: () => Response | Promise<Response>) => {
  const calls: { url: string; init: RequestInit }[] = [];
  return { calls, fetcher: { fetch: async (url: string, init: RequestInit) => (calls.push({ url, init }), answer()) } as unknown as Fetcher };
};

describe("home agents at the edge", () => {
  it("knows its routes and no others", () => {
    for (const p of [":pair", "/channel", "/self", "/streams/3f0e6c1e-0000-4000-8000-000000000000"]) expect(isAgentRoute(`/v1/agents${p}`)).toBe(true);
    for (const p of ["", "/", "/check", "/streams/../x", "/streams/abc", ":pair/x", "/work", "/revoke"]) expect(isAgentRoute(`/v1/agents${p}`)).toBe(false);
  });

  it("passes on the token and nothing of who the caller says to be", async () => {
    const h = hub(() => new Response(null, { status: 204 }));
    const req = new Request("https://api.test/v1/agents/self", { method: "DELETE", headers: { authorization: "Bearer pra_x", "x-actor-subject-id": "usr_owner", "x-internal-actor": "photos-worker", "x-agent-id": "agt_1", "x-agent-token-hash": "00", cookie: "a=b" } });
    expect((await handleAgentRoute(req, { STORAGE_HUB_WORKER: h.fetcher } as Env, "req_1", "/v1/agents/self")).status).toBe(204);
    expect(Object.fromEntries(h.calls[0]!.init.headers as Headers)).toEqual({ authorization: "Bearer pra_x", "x-request-id": "req_1" });
    expect(h.calls[0]!.url).toBe("https://storage-hub.internal/v1/agents/self");
  });

  it("gives the hub's answer as it is", async () => {
    const answer = new Response("x");
    const h = hub(() => answer);
    expect(await handleAgentRoute(new Request("https://api.test/v1/agents/channel"), { STORAGE_HUB_WORKER: h.fetcher } as Env, "r", "/v1/agents/channel")).toBe(answer);
  });

  it("limits tries at a code by address, whatever token comes with them", async () => {
    const keys: string[] = [];
    const ns = { idFromName: (n: string) => (keys.push(n), n), get: () => ({ fetch: async () => Response.json({ limit: 10, remaining: 0, resetEpoch: 0, retryAfterSec: 6, allowed: false }) }) } as unknown as DurableObjectNamespace;
    const h = hub(() => new Response());
    const req = new Request("https://api.test/v1/agents:pair", { method: "POST", body: "{}", headers: { authorization: "Bearer made-up", "cf-connecting-ip": "192.0.2.1" } });
    expect((await handleAgentRoute(req, { STORAGE_HUB_WORKER: h.fetcher, RATE_LIMITER_DO: ns } as Env, "r", "/v1/agents:pair")).status).toBe(429);
    expect([keys, h.calls.length]).toEqual([["rl:v1:identity:agent-pair:anon:agent-pair:192.0.2.1"], 0]);
  });

  it("says so when the hub is not there", async () => {
    const h = hub(() => Promise.reject(new Error("down")));
    for (const env of [{}, { STORAGE_HUB_WORKER: h.fetcher }]) expect((await handleAgentRoute(new Request("https://api.test/v1/agents/channel"), env as Env, "r", "/v1/agents/channel")).status).toBe(503);
  });
});
