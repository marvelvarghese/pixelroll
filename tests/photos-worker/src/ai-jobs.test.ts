import type { AiConnection, AiLibrarySettings } from "@saas/contracts/photos-ai";
import { admit, newGovernor, report } from "@photos-worker/ai/governor";
import { previewJpeg } from "@photos-worker/ai/preview";
import { contextForTenant } from "@saas/photos-db";
import { ADMIN, aiWorld, calls, chat, connect, ML, models, OTHER_ORG, OWNER, STRANGER, useModels, VIEWER, VLM, type World } from "./ai-world";

useModels();

async function ready(routes?: Record<string, string[]>, over: Record<string, unknown> = {}) {
  models.set("llm.test", chat());
  const w = aiWorld();
  const { tenantId, libraryId } = await w.setup();
  const c = await connect(w, { ...VLM, ...over });
  const on = (body: Record<string, unknown> = {}) => w.api<AiLibrarySettings>("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: routes ?? { caption: [c.id] }, acknowledged: [c.id], ...body });
  const settings = async () => (await w.api<AiLibrarySettings>("GET", `/libraries/${libraryId}/ai`)).data;
  const jobs = async () => (await w.index(tenantId)).select<{ asset_id: string; task: string; state: string; error: string | null; attempts: number; model_id: string | null; not_before: number }>("photos_ai_job");
  const add = async (over2: Record<string, string | number | null> = {}, preview = true) => {
    const id = await w.photo(tenantId, libraryId, over2, preview);
    await w.enqueue(tenantId, id);
    return id;
  };
  calls.length = 0;
  return { w, tenantId, libraryId, c, on, settings, jobs, add };
}

const results = async (w: World, tenantId: string) => (await w.index(tenantId)).select<{ asset_id: string; task: string; body: string; tags: string; model_id: string }>("photos_ai_result");

describe("no AI without a model and an opt-in", () => {
  it("a new library is off: an upload queues nothing and calls nobody, even with a model connected", async () => {
    const { w, settings, jobs, add } = await ready();
    await add();
    await w.runner.run();
    expect(await jobs()).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(await settings()).toMatchObject({ optedIn: false, routes: {}, consents: {}, features: { smartSearch: false, ocr: false, captions: false, faces: false } });
  });

  it("opting in without confirming where previews go is refused, naming the place", async () => {
    const { on, c, settings } = await ready();
    const r = await on({ acknowledged: [] });
    expect(r.status).toBe(409);
    expect(r.error).toMatchObject({ code: "consent_required", details: { connections: [{ id: c.id, sendsTo: "llm.test" }] } });
    expect((await settings()).optedIn).toBe(false);
  });

  it("keeps who agreed, to where and when; and turns on only what the probe passed", async () => {
    const { on, c } = await ready();
    const s = (await on()).data;
    expect(s.consents[c.id]).toEqual({ sendsTo: "llm.test", by: OWNER, at: expect.any(String) });
    expect(s.features).toEqual({ smartSearch: false, ocr: false, captions: true, faces: false });
  });

  it("a connection cannot be routed to a task it did not pass", async () => {
    models.set("half.test", (c) => (JSON.stringify(c.body).includes("Copy out") ? Response.json({ choices: [{ message: { content: '{"text":"?"}' } }] }) : chat()(c)));
    const { w, libraryId } = await ready();
    const half = await connect(w, { ...VLM, fields: { ...VLM.fields, url: "https://half.test/v1" } });
    const r = await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { ocr: [half.id] }, acknowledged: [half.id] });
    expect([r.status, r.error!.code]).toEqual([409, "task_not_supported"]);
  });

  it("switching off drops what waits, and a job already taken is checked again before it is sent", async () => {
    const { w, on, jobs, add, tenantId, libraryId } = await ready();
    await on();
    const id = await add();
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: false, routes: {}, acknowledged: [] });
    expect(await jobs()).toEqual([]);
    // As if it had been queued a moment before.
    await (await w.index(tenantId)).insert("photos_ai_job", { library_id: libraryId, asset_id: id, task: "caption", created_at: 1, updated_at: 1 });
    await w.runner.run();
    expect(calls).toHaveLength(0);
    expect((await jobs())[0]).toMatchObject({ state: "skipped" });
  });

  it("removing or pausing the model stops it too, and consent does not come back by itself", async () => {
    const { w, on, add, c, settings, jobs, libraryId } = await ready();
    await on();
    await w.api("PATCH", `/ai/connections/${c.id}`, { state: "paused" });
    await add();
    await w.runner.run();
    expect([calls.length, (await jobs()).map((j) => j.state), (await settings()).features.captions]).toEqual([0, ["queued"], false]);
    await w.api("PATCH", `/ai/connections/${c.id}`, { state: "active" });
    expect((await settings()).features.captions).toBe(true);
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: {}, acknowledged: [] });
    expect((await on({ acknowledged: [] })).error!.code).toBe("consent_required");
  });

  /** Does something while the model is thinking about its first photo. */
  const during = (act: () => Promise<unknown>) => {
    let first = true;
    const answer = chat();
    models.set("llm.test", (async (c: never) => {
      if (first) [first] = [false, await act()];
      return answer(c);
    }) as never);
  };

  it("removing or pausing the model, or switching off, stops the photos behind the one it has", async () => {
    for (const how of ["remove", "pause", "off"]) {
      const { w, on, add, c, libraryId } = await ready();
      await on();
      for (let i = 0; i < 12; i++) await add();
      during(() =>
        how === "remove" ? w.api("DELETE", `/ai/connections/${c.id}`)
        : how === "pause" ? w.api("PATCH", `/ai/connections/${c.id}`, { state: "paused" })
        : w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: false, routes: {}, acknowledged: [] }),
      );
      await w.runner.run();
      // Three are asked at a time, so those and what they were about to ask had gone.
      expect([how, calls.length <= 6]).toEqual([how, true]);
    }
  });

  it("an answer that comes after AI was switched off is not kept", async () => {
    const { w, on, add, libraryId, tenantId, jobs } = await ready();
    await on();
    await add();
    during(() => w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: false, routes: {}, acknowledged: [] }));
    await w.runner.run();
    expect([calls.length, await jobs(), await results(w, tenantId)]).toEqual([1, [], []]);
  });

  it("a photo locked while its preview was read is not sent", async () => {
    const { w, on, add, tenantId, jobs } = await ready();
    await on();
    const id = await add();
    const hub = w.env.STORAGE_HUB_WORKER as { fetch: (...a: unknown[]) => Promise<Response> };
    w.env.STORAGE_HUB_WORKER = { fetch: async (...a: unknown[]) => { await (await w.index(tenantId)).update("photos_asset", { id }, { visibility: "locked" }); return hub.fetch(...a); } };
    await w.runner.run();
    expect([calls.length, (await jobs())[0]!.state]).toEqual([0, "skipped"]);
  });

  it("one library's opt-in is not another's", async () => {
    const { w, on, tenantId, jobs } = await ready();
    await on();
    const other = "lib_01J00000000000000000000009";
    await (await w.control(tenantId)).insert("photos_library", { id: other, name: "Private", created_at: 1 });
    await w.enqueue(tenantId, await w.photo(tenantId, other));
    expect(await jobs()).toEqual([]);
  });
});

describe("a library's owner decides", () => {
  it("not the workspace's admin, not an editor of the library, not another workspace", async () => {
    const { w, tenantId, libraryId, c, on } = await ready();
    await w.setup(OTHER_ORG, STRANGER);
    const member = async (user: string, role: string) => (await w.control(tenantId)).insert("photos_library_member", { library_id: libraryId, user_id: user, role });
    const put = { optedIn: true, routes: { caption: [c.id] }, acknowledged: [c.id] };
    const tries = async (who: { actor: string; org?: string }) => [
      (await w.api("GET", `/libraries/${libraryId}/ai`, undefined, who)).status,
      (await w.api("PUT", `/libraries/${libraryId}/ai`, put, who)).status,
      (await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {}, who)).status,
    ];
    expect(await tries({ actor: ADMIN })).toEqual([404, 404, 404]);
    expect(await tries({ actor: STRANGER })).toEqual([404, 404, 404]);
    expect(await tries({ actor: STRANGER, org: OTHER_ORG })).toEqual([404, 404, 404]);
    await member(ADMIN, "editor");
    expect(await tries({ actor: ADMIN })).toEqual([200, 403, 403]);
    // Owning the library is enough, whatever someone is in the workspace.
    await member(VIEWER, "owner");
    expect(await tries({ actor: VIEWER })).toEqual([200, 200, 202]);
    expect((await on()).status).toBe(200);
  });
});

describe("only previews leave", () => {
  it("sends a new JPEG made from the preview, and never reads an original", async () => {
    const { w, on, add } = await ready();
    await on();
    const id = await add();
    await w.runner.run();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.picture).toBe(`JPEG:{"width":1024,"height":1024,"fit":"scale-down"}:bytes of .photos/${id}/preview.webp`);
    expect(w.reads).toEqual([`.photos/${id}/preview.webp`]);
  });

  it("a job that waited when the library became encrypted sends nothing, and nothing more is queued", async () => {
    const { w, tenantId, libraryId, on, jobs, add } = await ready();
    await on();
    await add();
    expect(await jobs()).toHaveLength(1);
    // Both at one moment, each having looked before the other wrote.
    await (await w.control(tenantId)).insert("photos_library_encryption", { library_id: libraryId, key_id: "0".repeat(16), key_check: "0".repeat(32), kdf: "{}", wrapped_key: "x", created_by: OWNER, created_at: Date.now(), updated_at: Date.now() });
    await w.runner.run();
    expect([calls.length, (await jobs()).map((j) => [j.state, j.error])]).toEqual([0, [["skipped", "This library is encrypted: no model can read its photos"]]]);
    await add();
    expect(await jobs()).toHaveLength(1);
  });

  it("a photo without a preview is skipped, not sent as it is, and gets another go when it is processed again", async () => {
    const { w, on, add, jobs, tenantId } = await ready();
    await on();
    const id = await add({}, false);
    await w.runner.run();
    expect([calls.length, w.reads.length]).toEqual([0, 0]);
    expect((await jobs())[0]).toMatchObject({ state: "skipped", error: "The photo has no preview" });
    await w.enqueue(tenantId, id);
    expect((await jobs())[0]).toMatchObject({ state: "queued", attempts: 0, error: null });
  });

  it("there is no other way to get a picture", async () => {
    const { w, tenantId, libraryId } = await ready();
    const id = await w.photo(tenantId, libraryId, {}, false);
    const ctx = (await contextForTenant(w.env as never, tenantId, "t"))!;
    await expect(previewJpeg(w.env as never, ctx, id, 100, "r")).rejects.toThrow();
    expect(w.reads).toEqual([]);
  });

  it.each([["hidden", { visibility: "hidden" }], ["locked", { visibility: "locked" }], ["trashed", { trashed_at: 5 }]])("a %s photo is not sent", async (_n, over) => {
    const { w, on, add, libraryId, jobs } = await ready();
    await on();
    await add(over);
    await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {});
    await w.runner.run();
    expect(calls).toHaveLength(0);
    expect((await jobs()).every((j) => j.state === "skipped")).toBe(true);
  });
});

describe("jobs", () => {
  it("keeps the answer with its model, and does not ask twice", async () => {
    const { w, on, add, settings, tenantId } = await ready();
    await on();
    const id = await add();
    await w.runner.run();
    await w.enqueue(tenantId, id);
    await w.runner.run();
    expect(calls).toHaveLength(1);
    expect(await results(w, tenantId)).toMatchObject([{ asset_id: id, task: "caption", body: "A dog on a beach", tags: '["dog","beach"]', model_id: "openai-compatible:gemma4" }]);
    expect((await settings()).progress).toEqual({ caption: { queued: 0, done: 1, failed: 0, skipped: 0 } });
  });

  it("new photos only by default; a backfill takes the rest, more than one round of them", async () => {
    const { w, on, tenantId, libraryId, settings } = await ready();
    for (let i = 0; i < 30; i++) await w.photo(tenantId, libraryId);
    await w.photo(tenantId, libraryId, { kind: "video", mime: "video/mp4" });
    await on();
    await w.runner.run();
    expect(calls).toHaveLength(0);
    const r = await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {});
    expect([r.status, r.data]).toEqual([202, { queued: { caption: 30 } }]);
    await w.runner.run();
    expect((await settings()).progress.caption).toMatchObject({ done: 30, queued: 0 });
    expect((await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {})).data).toEqual({ queued: { caption: 0 } });
    expect((await w.api("POST", `/libraries/${libraryId}/ai:reindex`, { scope: "all", task: "caption" })).data).toEqual({ queued: { caption: 30 } });
  });

  it("fails over to the next connection, and rests one that is down", async () => {
    models.set("b.test", chat(() => ({ caption: "From B", tags: [] })));
    const { w, c, libraryId, add, tenantId } = await ready();
    const b = await connect(w, { ...VLM, fields: { ...VLM.fields, url: "https://b.test/v1" } });
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { caption: [c.id, b.id] }, acknowledged: [c.id, b.id] });
    models.set("llm.test", () => new Response(null, { status: 500 }));
    calls.length = 0;
    for (let i = 0; i < 15; i++) await add();
    await w.runner.run();
    expect((await results(w, tenantId)).filter((x) => x.body === "From B")).toHaveLength(15);
    // Three failures open it; two more may have been on their way.
    expect(calls.filter((x) => x.host === "llm.test").length).toBeLessThanOrEqual(5);
    expect((await w.api<AiConnection[]>("GET", "/ai/connections")).data.map((x) => x.tripped)).toEqual(["unavailable", null]);
  });

  it("a monthly cap is never passed, probes count, and what waits runs when it is raised", async () => {
    const { w, on, c, add, jobs, settings } = await ready(undefined, { monthlyCallCap: 5 });
    await on();
    for (let i = 0; i < 9; i++) await add();
    await w.runner.run();
    expect(calls).toHaveLength(3); // 5, less the two probes
    const waiting = (await jobs()).filter((j) => j.state === "queued");
    expect(waiting).toHaveLength(6);
    expect(waiting.every((j) => j.attempts === 0 && new Date(j.not_before).getUTCDate() === 1)).toBe(true);
    expect((await w.api<AiConnection>("GET", `/ai/connections/${c.id}`)).data.callsThisMonth).toBe(5);
    expect((await w.api<AiConnection>("POST", `/ai/connections/${c.id}:probe`)).data.tasks.caption!.error).toBe("The monthly call limit is used up");
    await w.api("PATCH", `/ai/connections/${c.id}`, { monthlyCallCap: null });
    await w.api("POST", `/ai/connections/${c.id}:probe`);
    await w.runner.run();
    expect((await settings()).progress.caption).toMatchObject({ done: 9, queued: 0 });
  });

  it("what waits is kept while a model is paused, or checked with its calls used up", async () => {
    const { w, on, c, add, settings } = await ready(undefined, { monthlyCallCap: 2 });
    await on();
    for (let i = 0; i < 20; i++) await add();
    await w.runner.run();
    expect((await w.api<AiConnection>("POST", `/ai/connections/${c.id}:probe`)).data.tasks.caption).toMatchObject({ ok: true, error: "The monthly call limit is used up" });
    await w.api("PATCH", `/ai/connections/${c.id}`, { state: "paused" });
    await w.runner.run();
    expect((await settings()).progress.caption).toEqual({ queued: 20, done: 0, failed: 0, skipped: 0 });
    await w.api("PATCH", `/ai/connections/${c.id}`, { state: "active", monthlyCallCap: null });
    await w.runner.run();
    expect((await settings()).progress.caption).toEqual({ queued: 0, done: 20, failed: 0, skipped: 0 });
  });

  it("a refused key waits too, and nothing is read for photos nobody can be asked about", async () => {
    const { w, on, c, add, settings } = await ready();
    await on();
    models.set("llm.test", () => new Response(null, { status: 401 }));
    for (let i = 0; i < 30; i++) await add();
    w.reads.length = 0;
    await w.runner.run();
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(w.reads.length).toBeLessThanOrEqual(3);
    await w.api("POST", `/ai/connections/${c.id}:probe`);
    await w.runner.run();
    models.set("llm.test", chat());
    await w.api("POST", `/ai/connections/${c.id}:probe`);
    await w.runner.run();
    expect((await settings()).progress.caption).toEqual({ queued: 0, done: 30, failed: 0, skipped: 0 });
  });

  it("a job whose runner died is taken up again, by the alarm or the cron", async () => {
    const { scheduledAi } = await import("@photos-worker/ai/enqueue");
    const { w, on, add, tenantId, jobs } = await ready();
    await on();
    await add();
    const s = await w.index(tenantId);
    await s.update("photos_ai_job", { state: "queued" }, { state: "running", attempts: 1, updated_at: Date.now() });
    await w.runner.run();
    expect((await jobs())[0]!.state).toBe("running"); // someone may be at it
    expect(calls).toHaveLength(0);
    await s.update("photos_ai_job", { state: "running" }, { updated_at: Date.now() - 21 * 60_000 });
    await scheduledAi(w.env as never);
    await w.runner.run();
    expect((await jobs())[0]!.state).toBe("done");
  });

  it("gives up on a photo a model cannot do, after a few tries, but never because a model is down", async () => {
    const { w, on, add, jobs, tenantId } = await ready();
    await on();
    models.set("llm.test", () => Response.json({ choices: [{ message: { content: "I'd rather not say." } }] }));
    await add();
    const s = await w.index(tenantId);
    for (let i = 0; i < 8; i++) {
      await w.runner.run();
      await s.update("photos_ai_job", { state: "queued" }, { not_before: 0 });
      await w.enqueue(tenantId, (await jobs())[0]!.asset_id);
    }
    expect((await jobs())[0]).toMatchObject({ state: "failed", attempts: 5, error: "Its answer could not be read" });
    models.set("llm.test", () => new Response(null, { status: 503 }));
    await add();
    await w.runner.run();
    expect((await jobs()).find((j) => j.state === "queued")).toMatchObject({ attempts: 0 });
  });

  it("the cron clears what is left of a deleted photo", async () => {
    const { scheduledAi } = await import("@photos-worker/ai/enqueue");
    const { w, on, add, tenantId, jobs } = await ready();
    await on();
    const id = await add();
    await add();
    await w.runner.run();
    const s = await w.index(tenantId);
    await s.delete("photos_replica", { asset_id: id });
    for (const d of await s.select<{ id: string }>("photos_derivative", { asset_id: id })) await s.delete("photos_replica", { derivative_id: d.id });
    await s.delete("photos_derivative", { asset_id: id });
    await s.delete("photos_asset", { id });
    await scheduledAi(w.env as never);
    expect([(await jobs()).length, (await results(w, tenantId)).length]).toEqual([1, 1]);
  });
});

describe("the Immich app is told what works", () => {
  const features = async (w: World) => (await (await w.app("/server/features")).json()) as Record<string, boolean>;

  it("no AI connection: smart search, people and OCR are hidden; a model turns on its own and no more", async () => {
    const { w, libraryId } = await ready();
    expect((await w.platform("/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) })).status).toBe(201);
    expect(await features(w)).toMatchObject({ smartSearch: false, facialRecognition: false, ocr: false });
    const ml = await connect(w, ML);
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { ocr: [ml.id] }, acknowledged: [ml.id] });
    expect(await features(w)).toMatchObject({ smartSearch: false, facialRecognition: false, ocr: true });
    await w.api("DELETE", `/ai/connections/${ml.id}`);
    expect(await features(w)).toMatchObject({ smartSearch: false, facialRecognition: false, ocr: false });
  });
});

describe("pacing", () => {
  const t0 = Date.UTC(2026, 11, 31, 23, 59);
  it("counts by calendar month", () => {
    const g = newGovernor(t0);
    expect(admit(g, 1, t0)).toEqual({ ok: true });
    expect(admit(g, 1, t0)).toEqual({ ok: false, until: Date.UTC(2027, 0, 1), why: "cap" });
    expect(admit(g, 1, Date.UTC(2027, 0, 1))).toEqual({ ok: true });
  });
  it("rests after three outages, longer each time, at once for a refused key, and as long as a provider asks", () => {
    const g = newGovernor(t0);
    report(g, "unavailable", t0);
    report(g, "unavailable", t0);
    expect(admit(g, null, t0).ok).toBe(true);
    report(g, "unavailable", t0);
    expect(admit(g, null, t0)).toMatchObject({ ok: false, until: t0 + 30_000 });
    report(g, "unavailable", t0 + 30_001);
    expect(g.pausedUntil).toBe(t0 + 30_001 + 60_000);
    report(g, "answered", t0 + 100_000);
    report(g, "throttled", t0 + 100_000, 7000);
    expect(g.pausedUntil).toBe(t0 + 107_000);
    report(g, "answered", t0 + 107_001);
    report(g, "auth", t0 + 107_001);
    expect(g).toMatchObject({ reason: "auth", pausedUntil: t0 + 107_001 + 3_600_000 });
  });
});
