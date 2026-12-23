import type { AiConnection } from "@saas/contracts/photos-ai";
import { AI_MANIFESTS, aiProvider, readFields } from "@photos-worker/ai/providers";
import { aiWorld, calls, chat, connect, models, useModels, type Model } from "./ai-world";

useModels();

// Each provider as its documentation of December 2026 describes it: where it
// answers, what it wants in its headers and body, and how it refuses. A
// stand-in refuses anything its provider would.

interface Case {
  id: string;
  fields: Record<string, string>;
  host: string;
  path: string;
  headers: Record<string, string>;
  /** What the provider refuses in a request; a string is why. */
  refuses?: (b: Record<string, unknown>) => string | null;
}
const KEY = "key-0123456789";
const bearer = { authorization: `Bearer ${KEY}` };
const ACCOUNT = "0123456789abcdef0123456789abcdef";

const CASES: Case[] = [
  { id: "workers-ai", fields: { accountId: ACCOUNT, apiKey: KEY }, host: "api.cloudflare.com", path: `/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`, headers: bearer },
  { id: "openai", fields: { apiKey: KEY }, host: "api.openai.com", path: "/v1/chat/completions", headers: bearer, refuses: (b) => ("max_tokens" in b ? "max_tokens is not supported with this model" : null) },
  { id: "openrouter", fields: { apiKey: KEY }, host: "openrouter.ai", path: "/api/v1/chat/completions", headers: bearer },
  { id: "huggingface", fields: { apiKey: KEY }, host: "router.huggingface.co", path: "/v1/chat/completions", headers: bearer, refuses: (b) => ("max_completion_tokens" in b ? "unknown field" : null) },
  { id: "runpod", fields: { endpointId: "Abc123def456", apiKey: KEY }, host: "api.runpod.ai", path: "/v2/abc123def456/openai/v1/chat/completions", headers: bearer },
  { id: "modal", fields: { url: "https://me--vllm-serve.us-east.modal.direct/v1", modalKey: "wk-1", modalSecret: "ws-1" }, host: "me--vllm-serve.us-east.modal.direct", path: "/v1/chat/completions", headers: { "modal-key": "wk-1", "modal-secret": "ws-1" } },
  { id: "vast-ai", fields: { url: "https://one-two-three-four.trycloudflare.com/v1", apiKey: KEY }, host: "one-two-three-four.trycloudflare.com", path: "/v1/chat/completions", headers: bearer },
];

const served = (c: Case): Model => (call) => {
  for (const [k, v] of Object.entries(c.headers)) if (call.headers.get(k) !== v) return Response.json({ error: { message: `no ${k}` } }, { status: 401 });
  const why = c.refuses?.(call.body);
  return why ? Response.json({ error: { message: why } }, { status: 400 }) : chat()(call);
};

describe("OpenAI-shaped providers", () => {
  it.each(CASES)("$id is called where and how its documentation says, and passes its probe", async (c) => {
    models.set(c.host, served(c));
    const w = aiWorld();
    await w.setup();
    const r = await w.api<AiConnection>("POST", "/ai/connections", { provider: c.id, fields: c.fields });
    expect([r.status, r.data?.tasks.caption?.ok, r.data?.tasks.ocr?.ok]).toEqual([201, true, true]);
    expect(r.data.sendsTo).toBe(c.host);
    expect(new Set(calls.map((x) => x.path))).toEqual(new Set([c.path]));
    const content = (calls[0]!.body.messages as { content: { type: string; image_url?: { url: string } }[] }[])[0]!.content;
    expect(content.map((x) => x.type)).toEqual(["text", "image_url"]);
    expect(content[1]!.image_url!.url).toMatch(/^data:image\/jpeg;base64,\/9j\//);
    expect(calls[0]!.body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true, schema: { additionalProperties: false } } });
    expect(JSON.stringify([r.data, calls.map((x) => x.body)])).not.toMatch(/key-0123456789|ws-1/);
  });

  it("an OpenAI model that does not know the reasoning setting is asked without it", async () => {
    models.set("api.openai.com", (c) => ("reasoning_effort" in c.body ? Response.json({ error: { code: "unsupported_parameter" } }, { status: 400 }) : chat()(c)));
    const w = aiWorld();
    const { tenantId, libraryId } = await w.setup();
    const c = await connect(w, { provider: "openai", fields: { apiKey: KEY }, models: { caption: "gpt-5.4-mini", ocr: "gpt-5.4-mini" } });
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { caption: [c.id] }, acknowledged: [c.id] });
    await w.enqueue(tenantId, await w.photo(tenantId, libraryId));
    calls.length = 0;
    await w.runner.run();
    expect([calls.length, "reasoning_effort" in calls[0]!.body, "response_format" in calls[0]!.body]).toEqual([1, false, true]);
  });
});

describe("Anthropic", () => {
  const answer = (text: string, over = {}) => Response.json({ type: "message", content: [{ type: "thinking", thinking: "…" }, { type: "text", text }], stop_reason: "end_turn", ...over });
  const claude: Model = (c) => {
    if (c.headers.get("x-api-key") !== KEY || !c.headers.get("anthropic-version")) return Response.json({ type: "error", error: { type: "authentication_error" } }, { status: 401 });
    return answer(JSON.stringify(c.body).includes("Copy out") ? '{"text":"PIXELROLL 4827"}' : '{"caption":"Text on white","tags":["text"]}');
  };
  const body = { provider: "anthropic", fields: { apiKey: KEY } };

  it("is asked in its own shape, and its text is found after its thinking", async () => {
    models.set("api.anthropic.com", claude);
    const w = aiWorld();
    await w.setup();
    const c = (await w.api<AiConnection>("POST", "/ai/connections", body)).data;
    expect(c.tasks).toMatchObject({ caption: { ok: true }, ocr: { ok: true } });
    const b = calls[0]!.body as { messages: { content: { type: string; source?: Record<string, string> }[] }[]; max_tokens: number; output_config: unknown };
    expect(calls[0]!.path).toBe("/v1/messages");
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    expect(b.messages[0]!.content[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/jpeg" } });
    expect(calls[0]!.headers.get("anthropic-version")).toBe("2026-10-21");
    expect(b.output_config).toMatchObject({ effort: "low", format: { type: "json_schema", schema: { additionalProperties: false } } });
    expect(b).not.toHaveProperty("temperature");
  });

  it("a refusal and an answer cut short are not kept as answers", async () => {
    models.set("api.anthropic.com", claude);
    const w = aiWorld();
    const { tenantId, libraryId } = await w.setup();
    const c = await connect(w, body);
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { caption: [c.id] }, acknowledged: [c.id] });
    for (const bad of [answer("I can't help with that.", { stop_reason: "refusal" }), answer('{"caption":"A half', { stop_reason: "max_tokens" })]) {
      models.set("api.anthropic.com", () => bad);
      await w.enqueue(tenantId, await w.photo(tenantId, libraryId));
      await w.runner.run();
    }
    const s = await w.index(tenantId);
    expect(await s.select("photos_ai_result")).toEqual([]);
    expect((await s.select<{ error: string }>("photos_ai_job", {}, { orderBy: [["created_at", "asc"]] })).map((j) => j.error).sort()).toEqual(["Its answer could not be read", "The model declined to answer"]);
  });
});

describe("how providers refuse", () => {
  const say = async (id: string, fields: Record<string, string>, host: string, res: () => Response) => {
    models.set(host, res);
    const w = aiWorld();
    await w.setup();
    return w.api<AiConnection>("POST", "/ai/connections", { provider: id, fields });
  };
  const why = (r: { error?: { details: Record<string, unknown> } | undefined }) => (r.error!.details.tasks as Record<string, string>).caption;

  it.each([
    ["a bad key", 401, {}, "refused the key"],
    ["no permission", 403, {}, "refused the key"],
    ["no credit, OpenRouter's way", 402, {}, "no credit left"],
    ["no credit, OpenAI's way", 429, { error: { code: "credit_balance_exhausted" } }, "no credit left"],
    ["an unknown model", 404, { error: { code: "model_not_found" } }, "does not have that model"],
    ["too many requests", 429, {}, "limiting requests"],
    ["overloaded, Anthropic's way", 529, {}, "did not answer"],
  ])("%s", async (_n, status, body, text) => {
    const r = await say("openai", { apiKey: KEY }, "api.openai.com", () => Response.json(body, { status }));
    expect(r.status).toBe(422);
    expect(why(r)).toContain(text);
  });

  it("a rented machine that is asleep is saved and found ready later: Runpod's 524, Modal's 503 and 303", async () => {
    for (const [id, status] of [["runpod", 524], ["modal", 503], ["modal", 303]] as const) {
      const c = CASES.find((x) => x.id === id)!;
      models.set(c.host, () => new Response(null, { status, headers: { location: `https://${c.host}/result?id=1` } }));
      const w = aiWorld();
      await w.setup();
      const r = await w.api<AiConnection>("POST", "/ai/connections", { provider: id, fields: c.fields });
      expect([id, r.status, r.data.tasks.caption!.ok]).toEqual([id, 201, false]);
      models.set(c.host, served(c));
      expect((await w.api<AiConnection>("POST", `/ai/connections/${r.data.id}:probe`)).data.tasks.caption!.ok).toBe(true);
    }
  });

  it("photos wait for a machine that went to sleep, and none is given up on", async () => {
    const c = CASES.find((x) => x.id === "runpod")!;
    models.set(c.host, served(c));
    const w = aiWorld();
    const { tenantId, libraryId } = await w.setup();
    const conn = await connect(w, { provider: c.id, fields: c.fields });
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { caption: [conn.id] }, acknowledged: [conn.id] });
    models.set(c.host, () => new Response(null, { status: 524 }));
    for (let i = 0; i < 6; i++) await w.enqueue(tenantId, await w.photo(tenantId, libraryId));
    calls.length = 0;
    await w.runner.run();
    expect(calls.length).toBeLessThanOrEqual(5); // it rests after three failures
    const s = await w.index(tenantId);
    expect((await s.select<{ state: string }>("photos_ai_job")).every((j) => j.state === "queued")).toBe(true);
    models.set(c.host, served(c));
    await w.api("POST", `/ai/connections/${conn.id}:probe`);
    await w.runner.run();
    expect((await s.select<{ state: string }>("photos_ai_job")).every((j) => j.state === "done")).toBe(true);
  });
});

describe("what is typed in", () => {
  const problems = (id: string, fields: Record<string, string>) => {
    const r = readFields(aiProvider(id)!, fields);
    return "problems" in r ? r.problems : null;
  };
  it("a key cannot be sent to another host under a provider's name", () => {
    expect(problems("modal", { url: "https://modal.run.evil.com/v1", modalKey: "a", modalSecret: "b" })).toEqual({ url: ["Is not one of Modal's addresses"] });
    expect(problems("modal", { url: "https://evilmodal.run/v1", modalKey: "a", modalSecret: "b" })).toEqual({ url: ["Is not one of Modal's addresses"] });
    expect(problems("runpod", { endpointId: "x/../../y", apiKey: "k" })).toEqual({ endpointId: ["Does not look right"] });
    expect(problems("workers-ai", { accountId: `${ACCOUNT}/../x`, apiKey: "k" })).toEqual({ accountId: ["Does not look right"] });
    expect(problems("vast-ai", { url: "https://203.0.113.7:40123/v1", apiKey: "k" })).toEqual({ url: ["Must be a host name, not an IP address"] });
    expect(problems("openai", { apiKey: "k\r\nx: y" })).toEqual({ apiKey: ["Has characters that cannot be used"] });
  });

  it("no provider offers an embedding task or smart search, which are paused", () => {
    expect(new Set(AI_MANIFESTS.flatMap((m) => m.tasks))).toEqual(new Set(["caption", "ocr", "faces"]));
    expect(AI_MANIFESTS.map((m) => m.id).sort()).toEqual(["anthropic", "huggingface", "immich-ml", "immich-ml-home", "modal", "openai", "openai-compatible", "openrouter", "runpod", "vast-ai", "workers-ai"]);
  });
});
