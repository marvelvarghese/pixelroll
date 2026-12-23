import type { AiResult, Face, PeopleChanges, PeopleList } from "@saas/contracts/photos-ai";
import { aiJobs, aiPeople, aiResults, contextForTenant, controlScope, indexScope } from "@saas/photos-db";
import { runRound } from "@photos-worker/ai/runner";
import { erase } from "@photos-worker/trash";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { restoreGlobals } from "./hub-world";
import mlOcr from "./fixtures/immich-ml-ocr.json";
import { photosWorld } from "./photos-world";

// A photo whose file is replaced: what was known of the old picture goes, and
// the new one is looked at. The upload, the replacing and the pipeline are real.

afterEach(restoreGlobals);

let shot = 0;
const photo = () => jpeg(exifSegment({ 0x0131: { ascii: `n${++shot}` } }), sof(4000, 3000));

async function known() {
  const w = await photosWorld();
  await w.connect();
  const wakes: unknown[] = [];
  w.env.AI_RUNNER = { idFromName: (n: string) => n, get: () => ({ fetch: async (_u: string, init: RequestInit) => (wakes.push(JSON.parse(String(init.body))), Response.json({ data: { ok: true } })) }) };
  const id = await w.add(photo(), "image/jpeg");
  await w.run();
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  const s = indexScope(w.env as never, ctx);
  const c = controlScope(w.env as never, ctx);
  const aic = "aic_00000000000000000000000001";
  const ok = { ok: true, model: "m", latencyMs: 1, error: null, at: "" };
  await c.insert("photos_ai_connection", {
    id: aic, provider: "immich-ml", integration_ref: "iai_x", label: "Mine", endpoint: "https://ml.test", tasks: JSON.stringify({ caption: ok, ocr: ok, faces: ok }), created_by: "usr_owner", created_at: 1, updated_at: 1,
  });
  await c.update("photos_library", { id: w.libraryId }, { ai_optin: JSON.stringify({ optedIn: true, routes: { caption: [aic], ocr: [aic], faces: [aic] }, consents: { [aic]: { sendsTo: "ml.test", by: "usr_owner", at: "" } } }) });
  // As the runner leaves it when all three are done.
  await aiJobs(w.env as never, ctx).add(w.libraryId, id, ["caption", "ocr", "faces"], 1);
  await s.update("photos_ai_job", { asset_id: id }, { state: "done", model_id: "immich-ml:m" });
  const from = { libraryId: w.libraryId, assetId: id, modelId: "immich-ml:m", connectionId: aic };
  const results = aiResults(w.env as never, ctx);
  await results.run(results.saveStatements({ ...from, task: "ocr", body: "THE OLD PICTURE", tags: [] }, 1));
  const people = aiPeople(w.env as never, ctx);
  await results.run(await people.saveFacesStatements({ ...from, imageWidth: 100, imageHeight: 100, faces: [{ x1: 1, y1: 1, x2: 50, y2: 50, score: 0.9, embedding: "AAAA" }] }, 1));
  const [face] = await w.json<Face[]>(`/assets/${id}/faces`);
  const ana = await w.post<{ id: string }>(`/libraries/${w.libraryId}/people`, { name: "Ana" });
  await w.json(`/faces/${face!.id}`, { method: "PUT", body: JSON.stringify({ personId: ana.id }) });
  const changes = (entity: string, after = 0) => w.json<PeopleChanges>(`/libraries/${w.libraryId}/people:changes?entity=${entity}&after=${after}`);
  const jobs = async () => (await s.select<{ task: string; state: string }>("photos_ai_job", { asset_id: id })).map((j) => [j.task, j.state]).sort();
  const replace = async () => expect((await w.photos(`/assets/${id}/original`, { method: "PUT", body: photo() as never, headers: { "content-type": "image/jpeg" } })).status).toBe(200);
  return { w, s, ctx, id, face: face!, ana, changes, jobs, replace, wakes };
}

it("what was known of the old picture goes with it, and the new one is queued for everything", async () => {
  const { w, s, id, face, ana, changes, jobs, replace, wakes } = await known();
  const [f, p] = [(await changes("face")).cursor, (await changes("person")).cursor];
  await replace();
  expect(await jobs()).toEqual([]);
  expect(await s.select("photos_face")).toEqual([]);
  expect(await w.json<AiResult[]>(`/assets/${id}/ai`)).toEqual([]);
  expect((await changes("face", f)).changes).toMatchObject([{ id: face.id, op: "delete" }]);
  expect((await changes("person", p)).changes).toMatchObject([{ id: ana.id, op: "delete" }]);
  expect((await w.json<PeopleList>(`/libraries/${w.libraryId}/people`)).total).toBe(0);
  expect((await w.json<unknown[]>(`/libraries/${w.libraryId}/ai/search?q=picture`))).toEqual([]);

  wakes.length = 0;
  expect(await w.run()).toEqual([]);
  expect(await jobs()).toEqual([["caption", "queued"], ["faces", "queued"], ["ocr", "queued"]]);
  expect(wakes).toEqual([{ op: "wake", tenantId: w.tenantId }]);
});

it("asked for again before the new file is processed, the old preview is not sent for it", async () => {
  const { w, jobs, replace } = await known();
  await replace();
  await w.post(`/libraries/${w.libraryId}/ai:reindex`, {});
  const sent: unknown[] = [];
  const governor = { month: "", calls: 0, pausedUntil: 0, reason: null, failures: 0, trips: 0 };
  await runRound(w.env as never, w.tenantId, { of: () => governor, changed: () => undefined }, { fetchFn: (async (u: string) => (sent.push(u), Response.json({}))) as never });
  expect(sent).toEqual([]);
  expect(await jobs()).toEqual([["caption", "skipped"], ["faces", "skipped"], ["ocr", "skipped"]]);
  // Being processed puts it in the queue again.
  await w.run();
  expect(await jobs()).toEqual([["caption", "queued"], ["faces", "queued"], ["ocr", "queued"]]);
});

it("an answer about the old picture that comes after the replacing is not kept, whether or not the new one waits by then", async () => {
  for (const processed of [false, true]) {
    const { w, s, id, jobs, replace } = await known();
    const custody = w.env.INTEGRATIONS_WORKER as Fetcher;
    // The storage connection's own keys come from there too.
    w.env.INTEGRATIONS_WORKER = { fetch: async (u: string, init?: RequestInit) => (u.includes("/ai-credentials/") ? Response.json({ data: { secrets: { url: "https://ml.test", auth: "none" } } }) : custody.fetch(u, init)) };
    await s.update("photos_ai_job", { asset_id: id, task: "ocr" }, { state: "queued" });
    let asked = 0;
    const model = async () => {
      asked++;
      await replace();
      if (processed) await w.run();
      return Response.json(mlOcr);
    };
    const governor = { month: "", calls: 0, pausedUntil: 0, reason: null, failures: 0, trips: 0 };
    await runRound(w.env as never, w.tenantId, { of: () => governor, changed: () => undefined }, { fetchFn: model as never });
    expect(asked).toBe(1);
    expect(await s.select("photos_ai_result")).toEqual([]);
    expect(await jobs()).toEqual(processed ? [["caption", "queued"], ["faces", "queued"], ["ocr", "queued"]] : []);
  }
});

it("a photo that was not replaced or deleted after all keeps everything", async () => {
  const { w, s, ctx, id, face, ana } = await known();
  const kept = async () => {
    expect((await w.json<Face[]>(`/assets/${id}/faces`)).map((f) => [f.id, f.personId])).toEqual([[face.id, ana.id]]);
    expect((await w.json<AiResult[]>(`/assets/${id}/ai`)).map((r) => r.text)).toEqual(["THE OLD PICTURE"]);
    expect((await w.json<PeopleList>(`/libraries/${w.libraryId}/people`)).people).toMatchObject([{ id: ana.id, photos: 1 }]);
  };
  // Taken up by the pipeline while the new file was being stored: the replacing is refused.
  const hub = w.env.STORAGE_HUB_WORKER as { fetch(u: string, init?: RequestInit): Promise<Response> };
  w.env.STORAGE_HUB_WORKER = {
    fetch: async (u: string, init?: RequestInit) => {
      if (u.includes(":store")) await s.update("photos_asset", { id }, { pipeline_state: "running" });
      return hub.fetch(u, init);
    },
  };
  expect((await w.photos(`/assets/${id}/original`, { method: "PUT", body: photo() as never, headers: { "content-type": "image/jpeg" } })).status).toBe(409);
  await s.update("photos_asset", { id }, { pipeline_state: "done" });
  await kept();
  // Restored between being listed for deletion and being deleted.
  await w.post("/assets:trash", { assetIds: [id] });
  await w.post("/assets:restore", { assetIds: [id] });
  expect(await erase(w.env as never, ctx, s, [id], "req_t")).toEqual([]);
  await kept();
});
