import type { AiModelResults, AiResult, AiSearchHit } from "@saas/contracts/photos-ai";
import { snippet } from "@photos-worker/ai/results";
import { toImmichId } from "@saas/contracts/immich-ids";
import { expectImmich } from "./immich-schema";
import { ADMIN, aiWorld, chat, connect, models, OTHER_ORG, STRANGER, useModels, VIEWER, VLM } from "./ai-world";

useModels();

// What a sample set of screenshots says: words run together, accents, other
// scripts, and a value inside a longer one.
const SCREENS: Record<string, string> = {
  receipt: "Café Ünal\nTOTAL 42,50 EUR\nInvoice #INV-20391",
  boarding: "BOARDINGPASS\nLH1234 FRA → LIS\nSeat 14C",
  wifi: "Network: Blue Heron\nPassword: correct horse 77",
  tokyo: "東京駅 丸の内北口",
  chat: "See you at 7pm by the blue door",
  empty: "",
};

async function library() {
  let next = "";
  models.set("llm.test", chat((_c, task) => (task === "ocr" ? { text: SCREENS[next] } : { caption: `A screenshot, ${next}`, tags: ["screenshot", "phone"] })));
  const w = aiWorld();
  const { tenantId, libraryId } = await w.setup();
  const c = await connect(w, VLM);
  await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { caption: [c.id], ocr: [c.id] }, acknowledged: [c.id] });
  const ids: Record<string, string> = {};
  let at = Date.UTC(2026, 0, 1);
  for (next of Object.keys(SCREENS)) {
    ids[next] = await w.photo(tenantId, libraryId, { taken_at: (at += 86_400_000) });
    await w.enqueue(tenantId, ids[next]!);
    await w.runner.run();
  }
  const name = (id: string) => Object.keys(ids).find((k) => ids[k] === id)!;
  const find = async (q: string, more = "") => {
    const r = await w.api<AiSearchHit[]>("GET", `/libraries/${libraryId}/ai/search?q=${encodeURIComponent(q)}${more}`);
    return r.status === 200 ? r.data.map((h) => name(h.assetId)) : r.status;
  };
  const listed = async () => (await w.api<AiModelResults[]>("GET", `/libraries/${libraryId}/ai/results`)).data.map((m) => [m.task, m.modelId, m.count]);
  return { w, tenantId, libraryId, ids, c, find, listed };
}

describe("searching for text in photos", () => {
  it("finds what screenshots say: any case, no accents needed, inside a word, every word, any script", async () => {
    const { find } = await library();
    expect(await find("total", "&in=ocr")).toEqual(["receipt"]);
    expect(await find("cafe unal")).toEqual(["receipt"]);
    expect(await find("CAFÉ")).toEqual(["receipt"]);
    expect(await find("20391")).toEqual(["receipt"]);
    expect(await find("pass", "&in=ocr")).toEqual(["wifi", "boarding"]); // inside "BOARDINGPASS" too; newest first
    expect(await find("blue", "&in=ocr")).toEqual(["chat", "wifi"]);
    expect(await find("blue 77", "&in=ocr")).toEqual(["wifi"]);
    expect(await find("14C")).toEqual(["boarding"]);
    expect(await find("7", "&in=ocr")).toEqual(["chat", "wifi"]);
    expect(await find("東京")).toEqual(["tokyo"]);
    expect(await find("東京駅")).toEqual(["tokyo"]);
    expect(await find("zebra")).toEqual([]);
  });

  it("captions and tags are searched too, and a photo is listed once", async () => {
    const { find } = await library();
    expect(await find("phone")).toHaveLength(6);
    expect(await find("phone", "&in=ocr")).toEqual([]);
    expect(await find("screenshot receipt")).toEqual(["receipt"]);
  });

  it("a search is words, whatever it looks like", async () => {
    const { find } = await library();
    expect(await find('"blue" OR scope:*', "&in=ocr")).toEqual([]);
    expect(await find("inv-20391")).toEqual(["receipt"]);
    expect(await find("' OR 1=1 --")).toEqual([]);
    expect(await find('"" ()')).toBe(400);
    expect(await find("")).toBe(400);
  });

  it("pages, newest first", async () => {
    const { w, libraryId, find } = await library();
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const res = await w.api("GET", `/libraries/${libraryId}/ai/search?q=phone&limit=4${cursor ? `&cursor=${cursor}` : ""}`);
      const page = JSON.parse(res.text) as { data: AiSearchHit[]; meta: { cursor: string | null } };
      seen.push(...page.data.map((h) => h.assetId));
      cursor = page.meta.cursor;
    }
    expect([seen.length, new Set(seen).size]).toEqual([6, 6]);
    expect(await find("phone", "&cursor=nonsense")).toBe(400);
  });

  it("leaves out trashed, hidden and locked photos, other libraries and other workspaces", async () => {
    const { w, tenantId, ids, find, libraryId } = await library();
    const s = await w.index(tenantId);
    await s.update("photos_asset", { id: ids.wifi! }, { trashed_at: 1 });
    await s.update("photos_asset", { id: ids.chat! }, { visibility: "locked" });
    expect(await find("blue", "&in=ocr")).toEqual([]);
    const other = await w.setup(OTHER_ORG, STRANGER);
    const them = { org: OTHER_ORG, actor: STRANGER };
    expect((await w.api("GET", `/libraries/${other.libraryId}/ai/search?q=total`, undefined, them)).data).toEqual([]);
    for (const p of [`/libraries/${libraryId}/ai/search?q=total`, `/libraries/${libraryId}/ai/results`, `/assets/${ids.receipt}/ai`]) expect((await w.api("GET", p, undefined, them)).status).toBe(404);
    expect((await w.api("DELETE", `/libraries/${libraryId}/ai/results?model=openai-compatible:gemma4`, undefined, them)).status).toBe(404);
  });

  it("shows the part that matched", () => {
    expect(snippet(`${"x ".repeat(80)}needle ${"y ".repeat(200)}`, ["needle"])).toMatch(/^….*needle.*…$/);
    expect(snippet("short text", ["zzz"])).toBe("short text");
  });
});

describe("results belong to a model", () => {
  it("lists what is known of one photo", async () => {
    const { w, ids } = await library();
    const r = (await w.api<AiResult[]>("GET", `/assets/${ids.wifi}/ai`)).data;
    expect(r.map((x) => [x.task, x.modelId, x.text, x.tags])).toEqual([
      ["caption", "openai-compatible:gemma4", "A screenshot, wifi", ["screenshot", "phone"]],
      ["ocr", "openai-compatible:gemma4", SCREENS.wifi, []],
    ]);
  });

  it("another model's run adds its own; deleting one model's removes them and nothing else", async () => {
    const { w, tenantId, libraryId, c, find, listed } = await library();
    models.set("llm.test", chat((_c, task) => (task === "ocr" ? { text: "seen by the new one" } : { caption: "New", tags: [] })));
    await w.api("PATCH", `/ai/connections/${c.id}`, { models: { caption: "gemma4", ocr: "qwen3-vl" } });
    // Only OCR has a new model, so only OCR runs again.
    expect((await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {})).data).toEqual({ queued: { caption: 0, ocr: 6 } });
    await w.runner.run();
    const [OLD, NEW] = ["openai-compatible:gemma4", "openai-compatible:qwen3-vl"];
    expect(await listed()).toEqual([["caption", OLD, 6], ["ocr", OLD, 6], ["ocr", NEW, 6]]);
    expect(await find("total", "&in=ocr")).toEqual(["receipt"]);

    const before = await (await w.index(tenantId)).select("photos_asset");
    expect((await w.api("DELETE", `/libraries/${libraryId}/ai/results?model=${OLD}&task=ocr`)).data).toEqual({ deleted: 6 });
    expect(await listed()).toEqual([["caption", OLD, 6], ["ocr", NEW, 6]]);
    expect(await find("total", "&in=ocr")).toEqual([]);
    expect(await find("seen by", "&in=ocr")).toHaveLength(6);
    expect(await (await w.index(tenantId)).select("photos_asset")).toEqual(before);
  });

  it("deleted results can be made again, and running all again replaces rather than doubles", async () => {
    const { w, libraryId, listed, find } = await library();
    await w.api("DELETE", `/libraries/${libraryId}/ai/results?model=openai-compatible:gemma4`);
    expect(await listed()).toEqual([]);
    expect((await w.api("POST", `/libraries/${libraryId}/ai:reindex`, { task: "ocr" })).data).toEqual({ queued: { ocr: 6 } });
    await w.runner.run();
    await w.api("POST", `/libraries/${libraryId}/ai:reindex`, { task: "ocr", scope: "all" });
    await w.runner.run();
    expect(await listed()).toEqual([["ocr", "openai-compatible:gemma4", 6]]);
    expect(await find("phone")).toEqual([]);
  });

  it("is for the library's members to read, and its owner's to delete", async () => {
    const { w, tenantId, libraryId, ids, listed } = await library();
    await w.setup(OTHER_ORG, STRANGER);
    const tries = async (who: { actor: string; org?: string }) => [
      (await w.api("GET", `/libraries/${libraryId}/ai/search?q=blue`, undefined, who)).status,
      (await w.api("GET", `/libraries/${libraryId}/ai/results`, undefined, who)).status,
      (await w.api("GET", `/assets/${ids.wifi}/ai`, undefined, who)).status,
      (await w.api("DELETE", `/libraries/${libraryId}/ai/results?model=openai-compatible:gemma4`, undefined, who)).status,
    ];
    // Running the workspace does not open someone's library.
    for (const who of [{ actor: ADMIN }, { actor: VIEWER }, { actor: STRANGER }, { actor: STRANGER, org: OTHER_ORG }]) expect(await tries(who)).toEqual([404, 404, 404, 404]);
    const members = await w.control(tenantId);
    await members.insert("photos_library_member", { library_id: libraryId, user_id: VIEWER, role: "viewer" });
    await members.insert("photos_library_member", { library_id: libraryId, user_id: ADMIN, role: "editor" });
    for (const actor of [VIEWER, ADMIN]) expect(await tries({ actor })).toEqual([200, 200, 200, 403]);
    // What a locked photo says is for its owner alone.
    await (await w.index(tenantId)).update("photos_asset", { id: ids.wifi! }, { visibility: "locked" });
    expect((await w.api("GET", `/assets/${ids.wifi}/ai`, undefined, { actor: ADMIN })).status).toBe(404);
    expect((await w.api("GET", `/assets/${ids.wifi}/ai`)).status).toBe(200);
    expect((await w.api("DELETE", `/libraries/${libraryId}/ai/results`)).status).toBe(400);
    expect(await listed()).toHaveLength(2);
  });
});

describe("in the Immich app", () => {
  type Found = { assets: { count: number; items: { id: string }[]; nextPage: string | null } };
  it("searches for text in photos, with the filters a photo answers", async () => {
    const { w, ids, tenantId } = await library();
    const phone = await w.phone();
    const base = { personIds: [], visibility: "timeline", page: 1, size: 1000 };
    const search = async (b: Record<string, unknown>) => (await phone<Found>("POST", "/search/metadata", { ...base, ...b })).json.assets;
    const r = await phone<Found>("POST", "/search/metadata", { ...base, ocr: "blue" });
    expect(r.status).toBe(200);
    expectImmich("SearchResponseDto", r.json);
    expect(r.json.assets.items.map((a) => a.id)).toEqual([toImmichId(ids.chat!), toImmichId(ids.wifi!)]);
    expect((await search({ ocr: "blue", order: "asc" })).items[0]!.id).toBe(toImmichId(ids.wifi!));
    expect((await search({ ocr: "blue", takenAfter: "2026-01-05T00:00:00.000Z" })).count).toBe(1);
    expect((await search({ ocr: "blue", type: "VIDEO" })).count).toBe(0);
    expect((await search({ ocr: "blue", isFavorite: true })).count).toBe(0);
    await (await w.index(tenantId)).update("photos_asset", { id: ids.chat! }, { favourite: 1 });
    expect((await search({ ocr: "blue", isFavorite: true })).count).toBe(1);
    const first = await search({ ocr: "blue", size: 1 });
    expect([first.items[0]!.id, first.nextPage]).toEqual([toImmichId(ids.chat!), "2"]);
    const second = await search({ ocr: "blue", size: 1, page: 2 });
    expect([second.items[0]!.id, second.nextPage]).toEqual([toImmichId(ids.wifi!), null]);
  });

  it("narrows text by anything else, and refuses smart search", async () => {
    const { w, ids, tenantId, libraryId } = await library();
    const phone = await w.phone();
    const count = async (b: Record<string, unknown>) => (await phone<Found>("POST", "/search/metadata", b)).json.assets.count;
    expect(await count({ ocr: "blue", city: "Lisbon" })).toBe(0);
    await (await w.index(tenantId)).insert("photos_asset_place", { asset_id: ids.wifi!, library_id: libraryId, city: "Lisbon", state: null, country: "PT" });
    expect(await count({ ocr: "blue", city: "Lisbon" })).toBe(1);
    // Two letters are not in the text index and are looked for by hand; punctuation alone is no word.
    expect(await count({ ocr: "bl" })).toBe(await count({ ocr: "blue" }));
    expect(await count({ ocr: "?!" })).toBe(0);
    expect((await phone<{ total: number }>("POST", "/search/statistics", { ocr: "blue" })).json.total).toBe(2);
    // Off this server, its text is not here to be found.
    await (await w.control(tenantId)).delete("immich_server_library", { library_id: libraryId });
    expect(await count({ ocr: "blue" })).toBe(0);
    expect((await phone("POST", "/search/smart", { query: "a beach" })).status).toBe(400);
    expect((await w.app("/search/metadata", { method: "POST", body: '{"ocr":"blue"}' })).status).toBe(401);
  });
});
