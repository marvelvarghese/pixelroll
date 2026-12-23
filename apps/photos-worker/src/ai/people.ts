import type { Face, Person } from "@saas/contracts/photos-ai";
import { aiPeople, controlScope, indexScope, type AiPeople, type FaceRow, type PersonRow, type TenantContext } from "@saas/photos-db";
import { errorResponse, successResponse } from "../http.js";
import { readFirst } from "../storage-client.js";
import { tenantOf } from "./connections.js";
import { refuseAsset, refuseLibrary, type LibraryNeed } from "./library-access.js";
import type { AiRequest } from "./routes.js";

// People and faces (ai-integrations design §2, PXI-10): the native routes that
// PixelRoll's own apps and the Immich gateway use.

const PAGE = 100;
const CURSOR_RE = /^(-?\d{1,15})\.(ast_[0-9A-HJKMNP-TV-Z]{26})$/;
const PERSON_RE = /^per_[0-9A-HJKMNP-TV-Z]{26}$/;
const FACE_RE = /^fac_[0-9A-HJKMNP-TV-Z]{26}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

const iso = (ms: number) => new Date(ms).toISOString();

export function personWire(p: PersonRow): Person {
  return {
    id: p.id, libraryId: p.library_id, name: p.name, birthDate: p.birth_date, hidden: p.hidden === 1, favourite: p.favourite === 1, color: p.color,
    coverFaceId: p.shown_cover, photos: p.n, createdAt: iso(p.created_at), updatedAt: iso(p.updated_at),
  };
}

function faceWire(f: FaceRow): Face {
  return { id: f.id, assetId: f.asset_id, personId: f.person_id, imageWidth: f.image_width, imageHeight: f.image_height, box: { x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2 } };
}

type With = { ctx: TenantContext; people: AiPeople };

async function open(r: AiRequest): Promise<With | Response> {
  const ctx = await tenantOf(r);
  return ctx instanceof Response ? ctx : { ctx, people: aiPeople(r.env, ctx) };
}

/** The library in the path, if this person may do that in it. */
async function inLibrary(r: AiRequest, need: LibraryNeed): Promise<(With & { libraryId: string }) | Response> {
  const o = await open(r);
  if (o instanceof Response) return o;
  const libraryId = r.params[0]!;
  if (!(await controlScope(r.env, o.ctx).first("photos_library", { id: libraryId }, { columns: ["id"] }))) return missing("library", r);
  return (await refuseLibrary(r.env, o.ctx, libraryId, need, r.requestId)) ?? { ...o, libraryId };
}

/** The person in the path, if they are in a library where this person may do that. */
async function ofPerson(r: AiRequest, need: LibraryNeed): Promise<(With & { person: PersonRow }) | Response> {
  const o = await open(r);
  if (o instanceof Response) return o;
  const person = await o.people.person(r.params[0]!);
  if (!person) return missing("person", r);
  return (await refuseLibrary(r.env, o.ctx, person.library_id, need, r.requestId, "person")) ?? { ...o, person };
}

const missing = (what: string, r: AiRequest) => errorResponse("not_found", `No such ${what}`, 404, r.requestId);
const invalid = (why: string, r: AiRequest) => errorResponse("validation_failed", why, 400, r.requestId);
const number = (v: string | null, most: number, or: number) => (v !== null && /^\d{1,9}$/.test(v) ? Math.min(Number(v), most) : or);

/** What may be said about a person; a string is why it may not. */
function personPatch(b: Record<string, unknown>): { name?: string; birth_date?: string | null; hidden?: number; favourite?: number; color?: string | null } | string {
  const out: Exclude<ReturnType<typeof personPatch>, string> = {};
  if (b.name !== undefined) {
    if (typeof b.name !== "string" || b.name.trim().length > 200) return "name: up to 200 characters";
    out.name = b.name.trim();
  }
  if (b.birthDate !== undefined) {
    if (b.birthDate !== null && !(typeof b.birthDate === "string" && DATE_RE.test(b.birthDate) && !Number.isNaN(Date.parse(b.birthDate)))) return "birthDate is YYYY-MM-DD or null";
    out.birth_date = b.birthDate;
  }
  for (const k of ["hidden", "favourite"] as const) {
    if (b[k] === undefined) continue;
    if (typeof b[k] !== "boolean") return `${k} is true or false`;
    out[k] = b[k] ? 1 : 0;
  }
  if (b.color !== undefined) {
    if (b.color !== null && !(typeof b.color === "string" && COLOR_RE.test(b.color))) return "color is #rgb, #rrggbb or null";
    out.color = b.color;
  }
  return out;
}

/** GET …/libraries/{lib}/people?hidden=1&name=&least=&limit=&offset=; POST makes one by hand. */
export async function libraryPeople(r: AiRequest): Promise<Response> {
  const o = await inLibrary(r, r.request.method === "GET" ? "see" : "edit");
  if (o instanceof Response) return o;
  const { libraryId } = o;
  if (r.request.method === "POST") {
    const v = personPatch(((await r.request.json().catch(() => null)) ?? {}) as Record<string, unknown>);
    if (typeof v === "string") return invalid(v, r);
    const id = await o.people.create(libraryId, { name: v.name ?? "", birthDate: v.birth_date ?? null, hidden: v.hidden === 1, favourite: v.favourite === 1, color: v.color ?? null }, Date.now());
    return successResponse(personWire((await o.people.person(id))!), r.requestId, 201);
  }
  const q = r.url.searchParams;
  const [limit, offset] = [Math.max(1, number(q.get("limit"), 1000, PAGE)), number(q.get("offset"), 1e9, 0)];
  const name = q.get("name")?.trim();
  const least = Math.max(1, number(q.get("least"), 1000, 1));
  const [people, counts, waiting] = await Promise.all([
    o.people.people(libraryId, { hidden: q.get("hidden") === "1", limit, offset, least, ...(name ? { name } : {}) }),
    o.people.counts(libraryId, least),
    o.people.waitingCount(libraryId),
  ]);
  return successResponse({ people: people.map(personWire), total: counts.total, hidden: counts.hidden, facesWaiting: waiting }, r.requestId);
}

/** GET …/libraries/{lib}/people:changes?entity=person|face&after=&limit=: for a device that syncs. */
export async function peopleChanges(r: AiRequest): Promise<Response> {
  const o = await inLibrary(r, "see");
  if (o instanceof Response) return o;
  const { libraryId } = o;
  const q = r.url.searchParams;
  const entity = q.get("entity");
  if (entity !== "person" && entity !== "face") return invalid("entity is person or face", r);
  const limit = Math.max(1, number(q.get("limit"), 1000, 500));
  const after = number(q.get("after"), Number.MAX_SAFE_INTEGER, 0);
  const changes = await o.people.changes(libraryId, entity, after, limit);
  const ids = changes.filter((c) => c.op === "upsert").map((c) => c.entity_id);
  // One that is not there now, for this person, is gone: also a face in someone else's photo that was locked away.
  const now: Record<string, Person | Face> =
    entity === "person" ? Object.fromEntries((await o.people.peopleById(ids)).map((p) => [p.id, personWire(p)])) : Object.fromEntries((await o.people.facesById(ids)).map((f) => [f.id, faceWire(f)]));
  return successResponse({ changes: changes.map((c) => ({ seq: c.seq, id: c.entity_id, op: now[c.entity_id] ? c.op : ("delete" as const) })), now, cursor: changes.at(-1)?.seq ?? after, more: changes.length === limit }, r.requestId);
}

/** GET, PATCH, DELETE …/people/{per} */
export async function onePerson(r: AiRequest): Promise<Response> {
  const o = await ofPerson(r, r.request.method === "GET" ? "see" : "edit");
  if (o instanceof Response) return o;
  const p = o.person;
  if (r.request.method === "DELETE") {
    await o.people.remove(p, Date.now());
    return successResponse({ id: p.id, deleted: true }, r.requestId);
  }
  if (r.request.method === "PATCH") {
    const b = ((await r.request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const v: Exclude<ReturnType<typeof personPatch>, string> & { cover_face_id?: string } | string = personPatch(b);
    if (typeof v === "string") return invalid(v, r);
    if (b.coverFaceId !== undefined) {
      const f = typeof b.coverFaceId === "string" && FACE_RE.test(b.coverFaceId) ? await o.people.face(b.coverFaceId) : null;
      if (f?.person_id !== p.id) return invalid("coverFaceId: one of this person's faces", r);
      v.cover_face_id = f.id;
    }
    await o.people.update(p, v, Date.now());
  }
  return successResponse(personWire((await o.people.person(p.id))!), r.requestId);
}

/** POST …/people/{per}:merge {ids}: the others become this one. */
export async function mergePeople(r: AiRequest): Promise<Response> {
  const o = await ofPerson(r, "edit");
  if (o instanceof Response) return o;
  const b = ((await r.request.json().catch(() => null)) ?? {}) as { ids?: unknown };
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids as unknown[])] : [];
  if (ids.length === 0 || ids.length > 100 || !ids.every((x) => typeof x === "string" && PERSON_RE.test(x)) || ids.includes(r.params[0])) return invalid("ids: up to 100 other people", r);
  const to = o.person;
  const from = (await o.people.peopleById(ids as string[])).filter((p) => p.library_id === to.library_id);
  // Someone of another library is not theirs to know about here, so it is the same as nobody.
  if (from.length !== ids.length) return missing("person", r);
  if (!(await o.people.merge(to, from, Date.now()))) return missing("person", r);
  return successResponse(personWire((await o.people.person(to.id))!), r.requestId);
}

/** GET …/people/{per}/assets?cursor=&limit=: their photos, newest first. */
export async function personAssets(r: AiRequest): Promise<Response> {
  const o = await ofPerson(r, "see");
  if (o instanceof Response) return o;
  const q = r.url.searchParams;
  const cursor = q.get("cursor");
  const c = cursor === null ? null : CURSOR_RE.exec(cursor);
  if (cursor !== null && !c) return invalid("cursor is not one of ours", r);
  const limit = Math.max(1, number(q.get("limit"), 1000, PAGE));
  const rows = await o.people.assetsOf(r.params[0]!, { limit, before: c ? { takenAt: Number(c[1]), id: c[2]! } : null });
  const last = rows.length === limit ? rows.at(-1)! : null;
  return Response.json({ data: rows.map((a) => ({ assetId: a.id, takenAt: iso(a.taken_at) })), meta: { requestId: r.requestId, cursor: last ? `${last.taken_at}.${last.id}` : null } });
}

/** A square around a face, in the pixels of a picture of `w` by `h`: the face and half as much again, kept inside it. */
export function squareAround(f: FaceRow, w: number, h: number): { left: number; top: number; width: number; height: number } {
  const [sx, sy] = [w / f.image_width, h / f.image_height];
  const side = Math.max(1, Math.round(Math.min(Math.max((f.x2 - f.x1) * sx, (f.y2 - f.y1) * sy) * 1.5, w, h)));
  const fit = (mid: number, max: number) => Math.round(Math.min(Math.max(mid - side / 2, 0), max - side));
  return { left: fit(((f.x1 + f.x2) / 2) * sx, w), top: fit(((f.y1 + f.y2) / 2) * sy, h), width: side, height: side };
}

/** GET …/people/{per}/thumbnail: cut from a preview when asked for; nothing is stored. */
export async function personThumbnail(r: AiRequest): Promise<Response> {
  const o = await ofPerson(r, "see");
  if (o instanceof Response) return o;
  const f = await o.people.coverOf(r.params[0]!);
  if (!f) return missing("picture of them", r);
  if (!r.env.IMAGES || !r.env.STORAGE_HUB_WORKER) return errorResponse("internal_error", "Pictures are unavailable", 503, r.requestId);
  const s = indexScope(r.env, o.ctx);
  const d = await s.first<{ id: string; width: number | null; height: number | null }>("photos_derivative", { asset_id: f.asset_id, kind: "preview" });
  const copies = d ? await s.select<{ connection_id: string; path: string }>("photos_replica", { derivative_id: d.id, state: "ok" }, { columns: ["connection_id", "path"] }) : [];
  if (!d || copies.length === 0) return missing("picture of them", r);
  const preview = await readFirst(r.env.STORAGE_HUB_WORKER, o.ctx.tenantId, { replicas: copies.map((c) => ({ connectionId: c.connection_id, path: c.path })) }, r.requestId);
  const trim = squareAround(f, d.width ?? f.image_width, d.height ?? f.image_height);
  const made = await r.env.IMAGES.input(preview.body!).transform({ trim, width: 250, height: 250, fit: "cover" }).output({ format: "image/webp", quality: 80 });
  return new Response(made.response().body, { headers: { "content-type": "image/webp", "cache-control": "private, max-age=3600" } });
}

/** GET …/assets/{ast}/faces */
export async function assetFaces(r: AiRequest): Promise<Response> {
  const o = await open(r);
  if (o instanceof Response) return o;
  const refused = await refuseAsset(r.env, o.ctx, r.params[0]!, r.requestId);
  if (refused) return refused;
  return successResponse((await o.people.facesOf(r.params[0]!)).map(faceWire), r.requestId);
}

/** PUT …/faces/{fac} {personId}: whose it is; null for nobody's. It stays so. */
export async function oneFace(r: AiRequest): Promise<Response> {
  const o = await open(r);
  if (o instanceof Response) return o;
  const f = await o.people.face(r.params[0]!);
  if (!f) return missing("face", r);
  const refused = await refuseLibrary(r.env, o.ctx, f.library_id, "edit", r.requestId, "face");
  if (refused) return refused;
  const b = ((await r.request.json().catch(() => null)) ?? {}) as { personId?: unknown };
  if (b.personId !== null && !(typeof b.personId === "string" && PERSON_RE.test(b.personId))) return invalid("personId: a person, or null", r);
  if (b.personId !== null) {
    const p = await o.people.person(b.personId);
    if (!p || p.library_id !== f.library_id) return missing("person", r);
  }
  if (!(await o.people.assign(f.library_id, [f.id], b.personId, Date.now()))) return missing("person", r);
  return successResponse(faceWire((await o.people.face(f.id))!), r.requestId);
}
