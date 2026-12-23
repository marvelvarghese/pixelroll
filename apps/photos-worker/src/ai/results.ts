import { AI_TASKS, isAiTask, type AiModelResults, type AiResult, type AiSearchHit } from "@saas/contracts/photos-ai";
import { aiPeople, aiResults, controlScope, indexScope, plainText, searchWords } from "@saas/photos-db";
import { errorResponse, successResponse } from "../http.js";
import { tenantOf } from "./connections.js";
import { refuseLibrary, type LibraryNeed } from "./library-access.js";
import type { AiRequest } from "./routes.js";

// Reading, searching and deleting what models found (ai-integrations design
// §2; PXI-7, PXI-8). These work on stored text, so they answer whether or not a
// model is connected now: switching a model off does not take its work away.

const PAGE = 50;
const MODEL_RE = /^[\w-]{1,40}:[\w@][\w@./:+-]{0,199}$/;
const CURSOR_RE = /^(-?\d{1,15})\.(ast_[0-9A-HJKMNP-TV-Z]{26})$/;
const AROUND = 60;

async function libraryOf(r: AiRequest, need: LibraryNeed = "see") {
  const ctx = await tenantOf(r);
  if (ctx instanceof Response) return ctx;
  const libraryId = r.params[0]!;
  if (!(await controlScope(r.env, ctx).first("photos_library", { id: libraryId }, { columns: ["id"] }))) return errorResponse("not_found", "No such library", 404, r.requestId);
  const refused = await refuseLibrary(r.env, ctx, libraryId, need, r.requestId);
  return refused ?? { ctx, libraryId };
}

/** The text around the first word that is found as written; its start when none is (an accent, a tag). */
export function snippet(body: string, words: string[]): string {
  const low = plainText(body);
  // Positions only carry over when making it plain did not change its length.
  const at = low.length === body.length ? Math.max(0, Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0), body.length)) : 0;
  const from = at === body.length ? 0 : Math.max(0, at - AROUND);
  const to = Math.min(body.length, from + AROUND * 3);
  return `${from > 0 ? "…" : ""}${body.slice(from, to).replace(/\s+/g, " ").trim()}${to < body.length ? "…" : ""}`;
}

/** GET …/ai/search?q=&in=ocr|caption&cursor=&limit= */
export async function searchText(r: AiRequest): Promise<Response> {
  const l = await libraryOf(r);
  if (l instanceof Response) return l;
  const q = r.url.searchParams;
  const words = searchWords((q.get("q") ?? "").slice(0, 200));
  if (words.length === 0) return errorResponse("validation_failed", "q: a word to look for", 400, r.requestId);
  const where = q.get("in");
  if (where !== null && where !== "ocr" && where !== "caption") return errorResponse("validation_failed", "in is ocr or caption", 400, r.requestId);
  const cursor = q.get("cursor");
  const c = cursor === null ? null : CURSOR_RE.exec(cursor);
  if (cursor !== null && !c) return errorResponse("validation_failed", "cursor is not one of ours", 400, r.requestId);
  const limit = Math.min(Math.max(Math.trunc(Number(q.get("limit") ?? PAGE)) || PAGE, 1), 200);
  const hits = await aiResults(r.env, l.ctx).search(l.libraryId, words, where ? [where] : ["ocr", "caption"], { limit, before: c ? { takenAt: Number(c[1]), id: c[2]! } : null });
  const last = hits.length === limit ? hits.at(-1)! : null;
  const data: AiSearchHit[] = hits.map((h) => ({ assetId: h.asset_id, takenAt: new Date(h.taken_at).toISOString(), task: h.task, modelId: h.model_id, snippet: snippet(h.body, words) }));
  return Response.json({ data, meta: { requestId: r.requestId, cursor: last ? `${last.taken_at}.${last.asset_id}` : null } });
}

/** GET …/ai/results: by model. DELETE …/ai/results?model=&task=: one model's, and nothing else. */
export async function modelResults(r: AiRequest): Promise<Response> {
  const l = await libraryOf(r, r.request.method === "GET" ? "see" : "own");
  if (l instanceof Response) return l;
  const results = aiResults(r.env, l.ctx);
  const people = aiPeople(r.env, l.ctx);
  if (r.request.method === "GET") {
    const found = [...(await results.models(l.libraryId)), ...(await people.models(l.libraryId)).map((m) => ({ ...m, task: "faces" as const }))];
    const data: AiModelResults[] = found.map((m) => ({ task: m.task, modelId: m.model_id, count: m.n, latestAt: new Date(m.latest).toISOString() }));
    return successResponse(data, r.requestId);
  }
  const model = r.url.searchParams.get("model") ?? "";
  const task = r.url.searchParams.get("task");
  if (!MODEL_RE.test(model)) return errorResponse("validation_failed", "model: one of those the results list names", 400, r.requestId);
  if (task !== null && !isAiTask(task)) return errorResponse("validation_failed", `task is ${AI_TASKS.join(", ")}`, 400, r.requestId);
  let deleted = 0;
  if (task === null || task === "faces") deleted += await people.deleteModel(l.libraryId, model, Date.now());
  if (task !== "faces") deleted += await results.deleteModel(l.libraryId, model, task);
  return successResponse({ deleted }, r.requestId);
}

/** GET …/photos/assets/{ast}/ai */
export async function assetResults(r: AiRequest): Promise<Response> {
  const ctx = await tenantOf(r);
  if (ctx instanceof Response) return ctx;
  const assetId = r.params[0]!;
  const asset = await indexScope(r.env, ctx).first<{ library_id: string }>("photos_asset", { id: assetId }, { columns: ["library_id"] });
  if (!asset) return errorResponse("not_found", "No such asset", 404, r.requestId);
  const refused = await refuseLibrary(r.env, ctx, asset.library_id, "see", r.requestId, "asset");
  if (refused) return refused;
  const data: AiResult[] = (await aiResults(r.env, ctx).ofAsset(assetId)).map((x) => ({
    id: x.id, task: x.task, modelId: x.model_id, text: x.body, tags: JSON.parse(x.tags) as string[], createdAt: new Date(x.created_at).toISOString(),
  }));
  return successResponse(data, r.requestId);
}
