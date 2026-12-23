import { safeEndpoint } from "@photos-worker/ai/safe-endpoint";
import { AI_MANIFESTS } from "@photos-worker/ai/providers";
import type { AiConnection } from "@saas/contracts/photos-ai";
import { aiWorld, calls, chat, connect, ML, models, ORG, OTHER_ORG, STRANGER, useModels, VIEWER, VLM } from "./ai-world";

useModels();

describe("where a model may be", () => {
  it.each([
    "http://models.example.com/v1", "https://127.0.0.1/v1", "https://2130706433/", "https://0x7f.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://10.0.0.8:8080",
    "https://169.254.169.254/latest", "https://localhost/v1", "https://localhost./v1", "https://ollama/v1", "https://nas.local", "https://immich-gateway.internal/x", "https://x.home.arpa",
    "https://user:pw@models.example.com", "https://models.example.com/v1?key=1", "https://models.example.com/#x", "ftp://models.example.com", "file:///etc/passwd", "not a url", "",
  ])("refuses %s", (url) => expect(safeEndpoint(url).ok).toBe(false));

  it("accepts a public https name, with a port and a path", () => {
    expect(safeEndpoint(" https://Models.Example.com:8443/v1/ ")).toEqual({ ok: true, url: "https://models.example.com:8443/v1", host: "models.example.com:8443" });
  });
});

describe("AI connections", () => {
  it("probes each task, and says which the connection can do", async () => {
    const w = aiWorld();
    await w.setup();
    const c = (await w.api<AiConnection>("POST", "/ai/connections", ML)).data;
    expect(c).toMatchObject({ provider: "immich-ml", sendsTo: "ml.test", state: "active", tasks: { faces: { ok: true, model: "buffalo_l" }, ocr: { ok: true, model: "PP-OCRv5_mobile" } }, tripped: null });
    if (!process.env.IMMICH_ML_URL) expect(calls.map((x) => x.path)).toEqual(["/predict", "/predict"]);
    expect(c.callsThisMonth).toBe(2);
    expect(calls.every((x) => x.headers.get("authorization") === "Bearer ml-secret" && x.redirect === "manual")).toBe(true);
  });

  it("does not take the model's word for it: a wrong reading fails OCR and leaves captions", async () => {
    models.set("llm.test", (c) => Response.json({ choices: [{ message: { content: JSON.stringify(JSON.stringify(c.body).includes("Copy out") ? { text: "I can read text!" } : { caption: "Text on white", tags: [] }) } }] }));
    const w = aiWorld();
    await w.setup();
    const c = (await w.api<AiConnection>("POST", "/ai/connections", VLM)).data;
    expect(c.tasks.caption!.ok).toBe(true);
    expect(c.tasks.ocr).toMatchObject({ ok: false, error: "It did not read the test text correctly" });
  });

  it("asks again without a schema when a server refuses one, and remembers", async () => {
    models.set("llm.test", (c) => (c.body.response_format ? Response.json({ error: "unsupported" }, { status: 400 }) : chat()(c)));
    const w = aiWorld();
    const { tenantId, libraryId } = await w.setup();
    const c = await connect(w, VLM);
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { caption: [c.id] }, acknowledged: [c.id] });
    await w.enqueue(tenantId, await w.photo(tenantId, libraryId));
    calls.length = 0;
    await w.runner.run();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.response_format).toBeUndefined();
  });

  it("keeps nothing of a connection that passes no check, and repeats nothing the provider said", async () => {
    models.set("llm.test", () => new Response("bad key: llm-secret", { status: 401 }));
    const w = aiWorld();
    await w.setup();
    const r = await w.api("POST", "/ai/connections", VLM);
    expect(r.status).toBe(422);
    expect(r.error).toMatchObject({ code: "connection_check_failed", details: { tasks: { caption: expect.stringContaining("refused the key") } } });
    expect(r.text).not.toContain("llm-secret");
    expect((await w.api<AiConnection[]>("GET", "/ai/connections")).data).toEqual([]);
    const row = await w.platformDb.prepare("SELECT status, envelope FROM integrations_ai_grants").first();
    expect(row).toEqual({ status: "revoked", envelope: "{}" });
  });

  it("keeps a machine that is still starting, and finds out when it is checked again", async () => {
    models.set("llm.test", () => new Response(null, { status: 503 }));
    const w = aiWorld();
    await w.setup();
    const c = (await w.api<AiConnection>("POST", "/ai/connections", VLM)).data;
    expect(c.tasks.caption).toMatchObject({ ok: false, error: "It did not answer; it may still be starting" });
    models.set("llm.test", chat());
    const again = (await w.api<AiConnection>("POST", `/ai/connections/${c.id}:probe`)).data;
    expect(again.tasks).toMatchObject({ caption: { ok: true }, ocr: { ok: true } });
    // Asleep again: it can still do what it could.
    models.set("llm.test", () => new Response(null, { status: 303, headers: { location: "https://evil.test/" } }));
    expect((await w.api<AiConnection>("POST", `/ai/connections/${c.id}:probe`)).data.tasks.caption!.ok).toBe(true);
    expect(calls.some((x) => x.host === "evil.test")).toBe(false);
  });

  it("stores the key encrypted, never returns it, and erases it on removal", async () => {
    models.set("llm.test", chat());
    const w = aiWorld();
    await w.setup();
    const c = await connect(w, VLM);
    const stored = async () => String((await w.platformDb.prepare("SELECT envelope FROM integrations_ai_grants").first<{ envelope: string }>())!.envelope);
    expect(await stored()).not.toContain("llm-secret");
    const row = await w.api("GET", `/ai/connections/${c.id}`);
    expect(row.text).not.toMatch(/llm-secret|iai_/);
    expect((await w.api("DELETE", `/ai/connections/${c.id}`)).status).toBe(200);
    expect(await stored()).toBe("{}");
    expect((await w.api("GET", `/ai/connections/${c.id}`)).status).toBe(404);
  });

  it("a key that could not be erased is tried again: until then the model is paused, not gone", async () => {
    const w = aiWorld();
    await w.setup();
    const c = await connect(w, VLM);
    const custody = w.env.INTEGRATIONS_WORKER;
    w.env.INTEGRATIONS_WORKER = { fetch: async () => new Response(null, { status: 503 }) };
    expect((await w.api("DELETE", `/ai/connections/${c.id}`)).status).toBe(503);
    expect((await w.api<{ state: string }>("GET", `/ai/connections/${c.id}`)).data.state).toBe("paused");
    w.env.INTEGRATIONS_WORKER = custody;
    expect((await w.api("DELETE", `/ai/connections/${c.id}`)).status).toBe(200);
    expect((await w.api("GET", `/ai/connections/${c.id}`)).status).toBe(404);
    const [grant] = (await w.platformDb.prepare("SELECT status, envelope FROM integrations_ai_grants").all()).results;
    expect(grant).toEqual({ status: "revoked", envelope: "{}" });
  });

  it("refuses an address it must not call, before anything is stored or sent", async () => {
    const w = aiWorld();
    await w.setup();
    const r = await w.api("POST", "/ai/connections", { ...VLM, fields: { ...VLM.fields, url: "https://169.254.169.254/v1" } });
    expect(r.status).toBe(400);
    expect(r.error!.details).toEqual({ fields: { url: ["Must be a host name, not an IP address"] } });
    expect(calls).toHaveLength(0);
    expect(await w.platformDb.prepare("SELECT 1 FROM integrations_ai_grants").first()).toBeNull();
  });

  it("asks only for what the chosen protection needs, and sends an Access token as Access wants it", async () => {
    const w = aiWorld();
    await w.setup();
    const bad = await w.api("POST", "/ai/connections", { provider: "immich-ml", fields: { url: "https://ml.test", auth: "access", accessClientId: "id.access" } });
    expect(bad.error!.details).toEqual({ fields: { accessClientSecret: ["Required"] } });
    await connect(w, { provider: "immich-ml", fields: { url: "https://ml.test", auth: "access", accessClientId: "id.access", accessClientSecret: "s3cret", apiKey: "left over" } });
    expect(calls[0]!.headers.get("cf-access-client-id")).toBe("id.access");
    expect(calls[0]!.headers.get("cf-access-client-secret")).toBe("s3cret");
    expect(calls[0]!.headers.get("authorization")).toBeNull();
  });

  it("is an owner's or admin's to change, any member's to see, and nobody else's", async () => {
    models.set("llm.test", chat());
    const w = aiWorld();
    await w.setup();
    await w.setup(OTHER_ORG, STRANGER);
    const c = await connect(w, VLM);
    const viewer = { actor: VIEWER };
    expect((await w.api("GET", "/ai/connections", undefined, viewer)).status).toBe(200);
    for (const [m, p, b] of [
      ["POST", "/ai/connections", VLM], ["PATCH", `/ai/connections/${c.id}`, { label: "x" }], ["DELETE", `/ai/connections/${c.id}`, undefined], ["POST", `/ai/connections/${c.id}:probe`, undefined],
    ] as const) {
      expect([m, p, (await w.api(m, p, b, viewer)).status]).toEqual([m, p, 403]);
      expect([m, p, (await w.api(m, p, b, { actor: STRANGER })).status]).toEqual([m, p, 404]);
      if (p !== "/ai/connections") expect([m, p, (await w.api(m, p, b, { actor: STRANGER, org: OTHER_ORG })).status]).toEqual([m, p, 404]);
    }
    expect((await w.api<AiConnection[]>("GET", "/ai/connections", undefined, { actor: STRANGER, org: OTHER_ORG })).data).toEqual([]);
  });

  it("another workspace cannot mint the key by its ref, nor a storage caller at all", async () => {
    models.set("llm.test", chat());
    const w = aiWorld();
    await w.setup();
    await connect(w, VLM);
    const { id } = (await w.platformDb.prepare("SELECT id FROM integrations_ai_grants").first<{ id: string }>())!;
    const mint = (orgId: string, caller: string) =>
      (w.env.INTEGRATIONS_WORKER as Fetcher).fetch(`https://integrations.internal/v1/internal/ai-credentials/${id}/mint`, { method: "POST", headers: { "x-internal-caller": caller }, body: JSON.stringify({ orgId }) });
    expect((await mint(ORG, "photos-worker")).status).toBe(200);
    expect((await mint(OTHER_ORG, "photos-worker")).status).toBe(404);
    expect((await mint(ORG, "storage-hub-worker")).status).toBe(404);
  });

  it("lists providers with a default model for every task they offer", () => {
    for (const m of AI_MANIFESTS) for (const t of m.tasks) expect([m.id, t, typeof m.models[t]?.default]).toEqual([m.id, t, "string"]);
  });
});
