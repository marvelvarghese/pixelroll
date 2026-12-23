import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import type { Face, PeopleChanges, PeopleList, Person } from "@saas/contracts/photos-ai";
import type { AppUser } from "./auth.js";
import { userUuid } from "./auth.js";
import { signedIn } from "./groups.js";
import { immichError, immichJson } from "./http.js";
import { NativeError, nativeFetch, nativeJson, nativeOrNull, serverLibraries } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

// People and faces for the Immich app (ai-integrations PXI-10), over the
// native API. The v4 app builds its People page from the sync stream (PeopleV1
// and AssetFacesV3, see sync.ts) and calls the rest to change and show them.
// A person is a library's, so everyone on the server sees the same people.

type Body = Record<string, unknown>;
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const PERSON_RE = new RegExp(`^/people/${UUID}(?:/(statistics|thumbnail|merge|reassign))?$`);
const JSON_HEADERS = { "content-type": "application/json" };
/** Immich deals people out 500 at a time unless told otherwise. */
const PAGE = 500;

const bodyOf = async (r: ServerRequest): Promise<Body> => ((await r.request.json().catch(() => null)) ?? {}) as Body;
const person = (id: unknown): string | null => (typeof id === "string" ? fromImmichId(id, "per") : null);

export function personResponse(p: Person) {
  return {
    id: toImmichId(p.id), name: p.name, birthDate: p.birthDate, isHidden: p.hidden, isFavorite: p.favourite, ...(p.color ? { color: p.color } : {}),
    thumbnailPath: `/people/${toImmichId(p.id)}`, updatedAt: p.updatedAt, otherPeople: [], sharedBy: [], sharedWith: [],
  };
}

function faceResponse(f: Face, p: Person | null) {
  return {
    id: toImmichId(f.id), imageWidth: f.imageWidth, imageHeight: f.imageHeight, boundingBoxX1: f.box.x1, boundingBoxX2: f.box.x2, boundingBoxY1: f.box.y1, boundingBoxY2: f.box.y2,
    sourceType: "machine-learning", person: p ? personResponse(p) : null,
  };
}

/** The native person, if it is in one of this server's libraries. */
async function find(r: ServerRequest, u: AppUser, id: string | null): Promise<Person | null> {
  if (!id) return null;
  const p = await nativeOrNull<Person>(r, u, `/photos/people/${id}`);
  return p && (await serverLibraries(r, u)).includes(p.libraryId) ? p : null;
}

/** The native faces of a photo in one of this server's libraries; null when there is no such photo here. */
async function facesOf(r: ServerRequest, u: AppUser, assetId: string | null): Promise<Face[] | null> {
  if (!assetId) return null;
  const a = await nativeOrNull<{ libraryId: string }>(r, u, `/photos/assets/${assetId}`);
  return a && (await serverLibraries(r, u)).includes(a.libraryId) ? nativeOrNull<Face[]>(r, u, `/photos/assets/${assetId}/faces`) : null;
}

/** Immich's words for what can be said about a person, in ours; a string is why it cannot. */
async function patchOf(r: ServerRequest, u: AppUser, b: Body, of: Person | null): Promise<Body | string> {
  const out: Body = {};
  if (b.name !== undefined) out.name = b.name ?? "";
  if (b.birthDate !== undefined) out.birthDate = typeof b.birthDate === "string" ? b.birthDate.slice(0, 10) : b.birthDate;
  if (b.isHidden !== undefined) out.hidden = b.isHidden;
  if (b.isFavorite !== undefined) out.favourite = b.isFavorite;
  if (b.color !== undefined) out.color = b.color;
  if (b.featureFaceAssetId !== undefined && of) {
    const face = (await facesOf(r, u, typeof b.featureFaceAssetId === "string" ? fromImmichId(b.featureFaceAssetId, "ast") : null))?.find((f) => f.personId === of.id);
    if (!face) return "That photo does not show this person";
    out.coverFaceId = face.id;
  }
  return out;
}

function failed(err: unknown): Response {
  if (err instanceof NativeError) {
    if (err.status === 400) return immichError(400, "That cannot be saved");
    if (err.status === 403) return immichError(403, "You can look at people here, but not change them");
    if (err.status === 404) return immichError(404, "Not found");
  }
  return immichError(500, "That could not be done right now");
}

const guarded = (h: (r: ServerRequest, u: AppUser) => Promise<Response>) => signedIn((r, u) => h(r, u).catch(failed));
const send = <T>(r: ServerRequest, u: AppUser, method: string, path: string, body: unknown) => nativeJson<T>(r, u, path, { method, headers: JSON_HEADERS, body: JSON.stringify(body) });

on(
  "GET",
  "/people",
  guarded(async (r, u) => {
    const q = r.url.searchParams;
    const int = (k: string, or: number, most: number) => (/^\d{1,6}$/.test(q.get(k) ?? "") ? Math.min(Math.max(Number(q.get(k)), 1), most) : or);
    const [page, size, hidden] = [int("page", 1, 1e6), int("size", PAGE, 1000), q.get("withHidden") === "true"];
    const all: Person[] = [];
    let [total, hid] = [0, 0];
    // Up to the page asked for and one more, from each library, then as one list.
    for (const lib of await serverLibraries(r, u)) {
      for (let offset = 0; ; offset += 1000) {
        const l = await nativeOrNull<PeopleList>(r, u, `/photos/libraries/${lib}/people?limit=1000&offset=${offset}${hidden ? "&hidden=1" : ""}`);
        if (!l) break;
        all.push(...l.people);
        if (offset === 0) [total, hid] = [total + l.total, hid + l.hidden];
        if (l.people.length < 1000 || offset + 1000 > page * size) break;
      }
    }
    all.sort((a, b) => Number(b.favourite) - Number(a.favourite) || Number(b.name !== "") - Number(a.name !== "") || b.photos - a.photos || (a.id < b.id ? -1 : 1));
    return immichJson({ people: all.slice((page - 1) * size, page * size).map(personResponse), total, hidden: hid, hasNextPage: all.length > page * size });
  }),
);

on(
  "POST",
  "/people",
  guarded(async (r, u) => {
    const [lib] = await serverLibraries(r, u);
    if (!lib) return immichError(400, "This server exposes no library");
    const v = await patchOf(r, u, await bodyOf(r), null);
    if (typeof v === "string") return immichError(400, v);
    return immichJson(personResponse(await send<Person>(r, u, "POST", `/photos/libraries/${lib}/people`, v)), 201);
  }),
);

/** Several at once, each answered for. */
on(
  "PUT",
  "/people",
  guarded(async (r, u) => {
    const b = await bodyOf(r);
    const out = [];
    for (const item of (Array.isArray(b.people) ? (b.people as Body[]) : []).slice(0, 500)) {
      const p = await find(r, u, person(item?.id));
      const v = p ? await patchOf(r, u, item, p) : null;
      let ok = false;
      if (p && v && typeof v !== "string") ok = (await nativeFetch(r, u, `/photos/people/${p.id}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(v) })).ok;
      out.push({ id: String(item?.id ?? ""), success: ok, ...(ok ? {} : { error: p ? "validation" : "not_found" }) });
    }
    return immichJson(out);
  }),
);

on(
  "DELETE",
  "/people",
  guarded(async (r, u) => {
    const b = await bodyOf(r);
    for (const id of (Array.isArray(b.ids) ? b.ids : []).slice(0, 500)) {
      const p = await find(r, u, person(id));
      if (p) await send(r, u, "DELETE", `/photos/people/${p.id}`, undefined);
    }
    return new Response(null, { status: 204 });
  }),
);

/** Merges the rest into the first; `ids` are Immich's, the target first. */
async function merge(r: ServerRequest, u: AppUser, ids: unknown[]): Promise<Response> {
  if (ids.length < 2 || new Set(ids).size !== ids.length) return immichError(400, "At least two different people are needed to merge");
  const people = await Promise.all(ids.slice(0, 101).map((id) => find(r, u, person(id))));
  const to = people[0];
  const can = (p: Person | null | undefined): p is Person => Boolean(p && to && p.libraryId === to.libraryId);
  const from = people.slice(1).filter(can);
  if (to && from.length) await send(r, u, "POST", `/photos/people/${to.id}:merge`, { ids: from.map((p) => p.id) });
  return immichJson(ids.slice(0, 101).map((id, i) => (can(people[i]) ? { id, success: true } : { id, success: false, error: "not_found" })));
}
on("POST", "/people/merge", guarded(async (r, u) => { const b = await bodyOf(r); return merge(r, u, Array.isArray(b.ids) ? b.ids : []); }));

on(
  "GET",
  "/search/person",
  guarded(async (r, u) => {
    const name = r.url.searchParams.get("name")?.trim();
    if (!name) return immichError(400, "name is required");
    const out: Person[] = [];
    for (const lib of await serverLibraries(r, u)) out.push(...((await nativeOrNull<PeopleList>(r, u, `/photos/libraries/${lib}/people?limit=50&name=${encodeURIComponent(name)}${r.url.searchParams.get("withHidden") === "true" ? "&hidden=1" : ""}`))?.people ?? []));
    return immichJson(out.map(personResponse));
  }),
);

async function onePerson(r: ServerRequest, u: AppUser): Promise<Response> {
  const m = PERSON_RE.exec(r.path);
  if (!m) return immichError(404, "Person not found");
  const [, uuid, part] = m;
  const p = await find(r, u, person(uuid));
  if (!p) return immichError(404, "Person not found");
  switch (`${r.request.method} ${part ?? ""}`) {
    case "GET ":
      return immichJson(personResponse(p));
    case "PATCH ":
    case "PUT ": {
      const v = await patchOf(r, u, await bodyOf(r), p);
      if (typeof v === "string") return immichError(400, v);
      return immichJson(personResponse(await send<Person>(r, u, "PATCH", `/photos/people/${p.id}`, v)));
    }
    case "DELETE ":
      await send(r, u, "DELETE", `/photos/people/${p.id}`, undefined);
      return new Response(null, { status: 204 });
    case "GET statistics":
      return immichJson({ assets: p.photos });
    case "GET thumbnail": {
      const res = await nativeFetch(r, u, `/photos/people/${p.id}/thumbnail`);
      if (!res.ok) return immichError(404, "No picture of them is reachable right now");
      return new Response(res.body, { headers: { "content-type": res.headers.get("content-type") ?? "image/webp", "cache-control": "private, max-age=3600" } });
    }
    case "POST merge": {
      const b = await bodyOf(r);
      const res = await merge(r, u, [uuid, ...(Array.isArray(b.ids) ? b.ids : [])]);
      // This older call answers for the others only.
      return res.ok ? immichJson(((await res.json()) as unknown[]).slice(1)) : res;
    }
    case "PUT reassign": {
      // Each entry: the face `personId` has in the photo `assetId` becomes this person's.
      const b = await bodyOf(r);
      for (const item of (Array.isArray(b.data) ? (b.data as Body[]) : []).slice(0, 500)) {
        const from = person(item?.personId);
        const face = (await facesOf(r, u, typeof item?.assetId === "string" ? fromImmichId(item.assetId, "ast") : null))?.find((f) => f.personId === from);
        if (face && from) await send(r, u, "PUT", `/photos/faces/${face.id}`, { personId: p.id });
      }
      const now = await find(r, u, p.id);
      return immichJson(now ? [personResponse(now)] : []);
    }
    default:
      return immichError(404, `Cannot ${r.request.method} /api${r.path}`);
  }
}
// By the names of the pinned API, so that a key needs the permission it says. PUT of a person is served as its PATCH.
for (const [method, part] of [["GET", ""], ["PATCH", ""], ["DELETE", ""], ["GET", "/statistics"], ["GET", "/thumbnail"], ["POST", "/merge"], ["PUT", "/reassign"]] as const) on(method, `/people/{id}${part}`, guarded(onePerson));

on(
  "GET",
  "/faces",
  guarded(async (r, u) => {
    const faces = await facesOf(r, u, fromImmichId(r.url.searchParams.get("id") ?? "", "ast"));
    if (!faces) return immichError(404, "Asset not found");
    const people = new Map(await Promise.all([...new Set(faces.map((f) => f.personId))].filter((id): id is string => id !== null).map(async (id) => [id, await find(r, u, id)] as const)));
    return immichJson(faces.map((f) => faceResponse(f, f.personId ? (people.get(f.personId) ?? null) : null)));
  }),
);

/** `PUT /faces/{person}` with the face's id in the body: whose it is. */
on(
  "PUT",
  "/faces/{id}",
  guarded(async (r, u) => {
    const p = await find(r, u, person(r.params.id));
    const b = await bodyOf(r);
    const face = typeof b.id === "string" ? fromImmichId(b.id, "fac") : null;
    if (!p || !face) return immichError(404, "Not found");
    await send(r, u, "PUT", `/photos/faces/${face}`, { personId: p.id });
    return immichJson(personResponse((await find(r, u, p.id)) ?? p));
  }),
);

// ── the sync stream ─────────────────────────────────────────────────────────

/** Lines for PeopleV1 or AssetFacesV3 after a cursor: `[type, data, seq]`, in order. */
export async function peopleLines(r: ServerRequest, u: AppUser, stream: "PeopleV1" | "AssetFacesV3", after: number): Promise<[string, unknown, number][]> {
  const entity = stream === "PeopleV1" ? "person" : "face";
  const out: [string, unknown, number][] = [];
  for (const lib of await serverLibraries(r, u)) {
    let from = after;
    for (let page = 0; page < 200; page++) {
      const p = await nativeOrNull<PeopleChanges>(r, u, `/photos/libraries/${lib}/people:changes?entity=${entity}&after=${from}&limit=1000`);
      if (!p) break;
      for (const c of p.changes) {
        const v = p.now[c.id];
        if (entity === "person") out.push(v ? ["PersonV1", syncPerson(v as Person, u), c.seq] : ["PersonDeleteV1", { personId: toImmichId(c.id) }, c.seq]);
        else out.push(v ? ["AssetFaceV3", syncFace(v as Face), c.seq] : ["AssetFaceDeleteV1", { assetFaceId: toImmichId(c.id) }, c.seq]);
      }
      from = p.cursor;
      if (!p.more) break;
    }
  }
  return out.sort((a, b) => a[2] - b[2]);
}

function syncPerson(p: Person, u: AppUser) {
  return {
    // The app shows a person to their owner, and a library's people are everyone's on this server.
    id: toImmichId(p.id), ownerId: userUuid(u.userId), name: p.name, birthDate: p.birthDate ? `${p.birthDate}T00:00:00.000Z` : null, isHidden: p.hidden, isFavorite: p.favourite,
    color: p.color, faceAssetId: p.coverFaceId ? toImmichId(p.coverFaceId) : null, createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}

function syncFace(f: Face) {
  return {
    id: toImmichId(f.id), assetId: toImmichId(f.assetId), personId: f.personId ? toImmichId(f.personId) : null, imageWidth: f.imageWidth, imageHeight: f.imageHeight,
    boundingBoxX1: f.box.x1, boundingBoxY1: f.box.y1, boundingBoxX2: f.box.x2, boundingBoxY2: f.box.y2, sourceType: "machine-learning", deletedAt: null, isVisible: true,
  };
}
