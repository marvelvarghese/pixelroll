import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import type { Face, PeopleList, Person } from "@saas/contracts/photos-ai";
import { userUuid, type AppUser } from "./auth.js";
import { MIN_FACES, signedIn } from "./groups.js";
import { bodyOf, flag, ImmichError } from "./http.js";
import { NativeError, nativeFetch, nativeJson, nativeOrNull, sending, serverLibraries, uploadLibrary } from "./native.js";
import { on, type ServerRequest } from "./surface.js";

// People and faces for the Immich app (ai-integrations PXI-10, PXK-12), over
// the native API. The v4 app builds its People page from the sync stream
// (PeopleV1 and AssetFacesV3, see sync.ts) and calls the rest to change and
// show them. A person is a library's, so its members see the same people. The
// native API knows only this server's libraries here (`LIBRARY_SCOPE`).

type Body = Record<string, unknown>;
/** Immich deals people out 500 at a time unless told otherwise. */
const PAGE = 500;
const MOST = 500;

const person = (id: unknown): string | null => (typeof id === "string" ? fromImmichId(id, "per") : null);
const noAccess = (what: string) => new ImmichError(400, `Not found or no ${what} access`);
const listOf = (v: unknown, field: string): Body[] => {
  if (!Array.isArray(v) || v.length > MOST) throw new ImmichError(400, `${field}: up to ${MOST}`);
  return v.map((x) => (x && typeof x === "object" ? (x as Body) : {}));
};

export function personResponse(p: Person) {
  return {
    id: toImmichId(p.id), name: p.name, birthDate: p.birthDate, isHidden: p.hidden, isFavorite: p.favourite, ...(p.color ? { color: p.color } : {}),
    thumbnailPath: `/people/${toImmichId(p.id)}`, updatedAt: p.updatedAt, otherPeople: [], sharedBy: [], sharedWith: [],
  };
}

const faceResponse = (f: Face, p: Person | null | undefined) => ({
  id: toImmichId(f.id), imageWidth: f.imageWidth, imageHeight: f.imageHeight, boundingBoxX1: f.box.x1, boundingBoxX2: f.box.x2, boundingBoxY1: f.box.y1, boundingBoxY2: f.box.y2,
  sourceType: "machine-learning", person: p ? personResponse(p) : null,
});

async function find(r: ServerRequest, u: AppUser, uuid: unknown): Promise<Person | null> {
  const id = person(uuid);
  return id ? nativeOrNull<Person>(r, u, `/photos/people/${id}`) : null;
}

/** The person in the path. */
async function named(r: ServerRequest, u: AppUser, need = "person.read"): Promise<Person> {
  const p = await find(r, u, r.params.id);
  if (!p) throw noAccess(need);
  return p;
}

/** The faces in a photo; null when there is no such photo for this person here. */
async function facesOf(r: ServerRequest, u: AppUser, uuid: unknown): Promise<Face[] | null> {
  const id = typeof uuid === "string" ? fromImmichId(uuid, "ast") : null;
  return id ? nativeOrNull<Face[]>(r, u, `/photos/assets/${id}/faces`) : null;
}

/** Who is in a photo, as its page shows them; the hidden ones are not said. */
export async function peopleIn(r: ServerRequest, u: AppUser, assetUuid: string) {
  const ids = [...new Set((await facesOf(r, u, assetUuid))?.flatMap((f) => f.personId ?? []))].slice(0, 50);
  const people = await Promise.all(ids.map((id) => nativeOrNull<Person>(r, u, `/photos/people/${id}`)));
  return people.flatMap((p) => (p && !p.hidden ? [personResponse(p)] : []));
}

/** Immich's words for what can be said about a person, in ours. */
async function patchOf(r: ServerRequest, u: AppUser, b: Body, of: Person | null): Promise<Body> {
  const out: Body = {};
  if (b.name !== undefined) out.name = b.name ?? "";
  if (b.birthDate !== undefined) out.birthDate = typeof b.birthDate === "string" ? b.birthDate.slice(0, 10) || null : b.birthDate;
  if (b.isHidden !== undefined) out.hidden = b.isHidden;
  if (b.isFavorite !== undefined) out.favourite = b.isFavorite;
  if (b.color !== undefined) out.color = b.color;
  if (b.featureFaceAssetId !== undefined && of) {
    const face = (await facesOf(r, u, b.featureFaceAssetId))?.find((f) => f.personId === of.id);
    if (!face) throw new ImmichError(400, "That photo does not show this person");
    out.coverFaceId = face.id;
  }
  return out;
}

on("GET", "/people", signedIn(async (r, u) => {
  const q = r.url.searchParams;
  const int = (k: string, or: number, most: number) => {
    const v = Number(q.get(k) ?? or);
    if (!Number.isInteger(v) || v < 1 || v > most) throw new ImmichError(400, `${k}: 1 to ${most}`);
    return v;
  };
  const [page, size, hidden] = [int("page", 1, 1e5), int("size", PAGE, 1000), flag(q, "withHidden") === true];
  const all: Person[] = [];
  let [total, hid] = [0, 0];
  // Up to the page asked for and one more, from each library, then as one list.
  for (const lib of await serverLibraries(r, u)) {
    for (let offset = 0; ; offset += 1000) {
      const l = await nativeOrNull<PeopleList>(r, u, `/photos/libraries/${lib}/people?least=${MIN_FACES}&limit=1000&offset=${offset}${hidden ? "&hidden=1" : ""}`);
      if (!l) break;
      all.push(...l.people);
      if (offset === 0) [total, hid] = [total + l.total, hid + l.hidden];
      if (l.people.length < 1000 || offset + 1000 > page * size) break;
    }
  }
  const last = (v: boolean) => Number(v);
  all.sort((a, b) => last(a.hidden) - last(b.hidden) || last(b.favourite) - last(a.favourite) || last(!a.name) - last(!b.name) || b.photos - a.photos || a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1));
  return { people: all.slice((page - 1) * size, page * size).map(personResponse), total, hidden: hid, hasNextPage: all.length > page * size };
}));

on("POST", "/people", signedIn(async (r, u) => {
  const lib = await uploadLibrary(r, u);
  if (!lib) throw new ImmichError(400, "You cannot add to a library on this server");
  return personResponse(await nativeJson<Person>(r, u, `/photos/libraries/${lib}/people`, sending("POST", await patchOf(r, u, await bodyOf(r.request), null))));
}));

/** Several at once, each answered for. */
on("PUT", "/people", signedIn(async (r, u) => {
  const out = [];
  for (const item of listOf((await bodyOf(r.request)).people, "people")) {
    const id = String(item.id ?? "");
    const p = await find(r, u, item.id);
    try {
      if (p) await nativeJson(r, u, `/photos/people/${p.id}`, sending("PATCH", await patchOf(r, u, item, p)));
      out.push(p ? { id, success: true } : { id, success: false, error: "not_found" });
    } catch (err) {
      const status = err instanceof NativeError || err instanceof ImmichError ? err.status : 500;
      if (status >= 500) throw err;
      out.push({ id, success: false, error: status === 403 ? "no_permission" : status === 404 ? "not_found" : "validation" });
    }
  }
  return out;
}));

on("DELETE", "/people", signedIn(async (r, u) => {
  const { ids } = await bodyOf(r.request);
  if (!Array.isArray(ids) || ids.length > MOST) throw new ImmichError(400, `ids: up to ${MOST}`);
  const people = [];
  for (const id of ids) {
    const p = await find(r, u, id);
    if (!p) throw noAccess("person.delete");
    people.push(p);
  }
  for (const p of people) await nativeOrNull(r, u, `/photos/people/${p.id}`, { method: "DELETE" });
}));

/** Merges the rest into the first, and answers for each. */
async function merge(r: ServerRequest, u: AppUser, ids: unknown[]) {
  if (ids.length > 101) throw new ImmichError(400, "ids: up to 100 at once");
  if (new Set(ids).size !== ids.length) throw new ImmichError(400, "Cannot merge a person into themselves");
  if (ids.length < 2) throw new ImmichError(400, "At least two people are needed to merge");
  const [to, ...rest] = await Promise.all(ids.map((id) => find(r, u, id)));
  if (!to) throw noAccess("person.merge");
  // People of two libraries stay two: the members of each see only their own.
  const from = rest.map((p) => (p && p.libraryId === to.libraryId ? p : null));
  const some = from.flatMap((p) => p?.id ?? []);
  if (some.length) await nativeJson(r, u, `/photos/people/${to.id}:merge`, sending("POST", { ids: some }));
  return ids.map((id, i) => (i === 0 || from[i - 1] ? { id, success: true } : { id, success: false, error: "not_found" }));
}
const idsIn = async (r: ServerRequest): Promise<unknown[]> => {
  const { ids } = await bodyOf(r.request);
  if (!Array.isArray(ids)) throw new ImmichError(400, "ids: a list");
  return ids;
};
on("POST", "/people/merge", signedIn(async (r, u) => merge(r, u, await idsIn(r))));
// This older call answers for the others only.
on("POST", "/people/{id}/merge", signedIn(async (r, u) => (await merge(r, u, [r.params.id, ...(await idsIn(r))])).slice(1)));

on("GET", "/search/person", signedIn(async (r, u) => {
  const q = r.url.searchParams;
  const name = q.get("name")?.trim();
  if (!name) throw new ImmichError(400, "name is required");
  const query = new URLSearchParams({ limit: "50", name, ...(flag(q, "withHidden") ? { hidden: "1" } : {}) });
  const found = await Promise.all((await serverLibraries(r, u)).map((lib) => nativeOrNull<PeopleList>(r, u, `/photos/libraries/${lib}/people?${query}`)));
  return found.flatMap((l) => l?.people ?? []).map(personResponse);
}));

on("GET", "/people/{id}", signedIn(async (r, u) => personResponse(await named(r, u))));
on("PATCH", "/people/{id}", signedIn(async (r, u) => {
  const p = await named(r, u, "person.update");
  return personResponse(await nativeJson<Person>(r, u, `/photos/people/${p.id}`, sending("PATCH", await patchOf(r, u, await bodyOf(r.request), p))));
}));
on("DELETE", "/people/{id}", signedIn(async (r, u) => {
  await nativeJson(r, u, `/photos/people/${(await named(r, u, "person.delete")).id}`, { method: "DELETE" });
}));
on("GET", "/people/{id}/statistics", signedIn(async (r, u) => ({ assets: (await named(r, u)).photos })));

on("GET", "/people/{id}/thumbnail", signedIn(async (r, u) => {
  const res = await nativeFetch(r, u, `/photos/people/${(await named(r, u)).id}/thumbnail`);
  if (!res.ok) throw new ImmichError(404, "No picture of them can be had right now");
  return new Response(res.body, { headers: { "content-type": res.headers.get("content-type") ?? "image/webp", "cache-control": "private, max-age=3600" } });
}));

/** Each entry: the face `personId` has in the photo `assetId` becomes this person's. */
on("PUT", "/people/{id}/reassign", signedIn(async (r, u) => {
  const p = await named(r, u, "person.reassign");
  for (const item of listOf((await bodyOf(r.request)).data, "data")) {
    const from = person(item.personId);
    const face = from && (await facesOf(r, u, item.assetId))?.find((f) => f.personId === from);
    if (face) await nativeJson(r, u, `/photos/faces/${face.id}`, sending("PUT", { personId: p.id }));
  }
  return [personResponse(await named(r, u))];
}));

on("GET", "/faces", signedIn(async (r, u) => {
  const faces = await facesOf(r, u, r.url.searchParams.get("id"));
  if (!faces) throw noAccess("asset.read");
  const ids = [...new Set(faces.flatMap((f) => f.personId ?? []))];
  const people = new Map(await Promise.all(ids.map(async (id) => [id, await nativeOrNull<Person>(r, u, `/photos/people/${id}`)] as const)));
  return faces.map((f) => faceResponse(f, f.personId === null ? null : people.get(f.personId)));
}));

/** The person in the path, and the face's id in the body: whose it is. */
on("PUT", "/faces/{id}", signedIn(async (r, u) => {
  const p = await named(r, u, "face.update");
  const { id } = await bodyOf(r.request);
  const face = typeof id === "string" ? fromImmichId(id, "fac") : null;
  if (!face) throw noAccess("face.update");
  await nativeJson(r, u, `/photos/faces/${face}`, sending("PUT", { personId: p.id }));
  return personResponse(await named(r, u));
}));

// ── lines of the sync stream ────────────────────────────────────────────────

export const personLine = (p: Person, u: AppUser) => ({
  // The app shows a person to their owner, and a library's people are all its members'.
  id: toImmichId(p.id), ownerId: userUuid(u.userId), name: p.name, birthDate: p.birthDate ? `${p.birthDate}T00:00:00.000Z` : null, isHidden: p.hidden, isFavorite: p.favourite,
  color: p.color, faceAssetId: p.coverFaceId ? toImmichId(p.coverFaceId) : null, createdAt: p.createdAt, updatedAt: p.updatedAt,
});

export const faceLine = (f: Face) => ({
  id: toImmichId(f.id), assetId: toImmichId(f.assetId), personId: f.personId ? toImmichId(f.personId) : null, imageWidth: f.imageWidth, imageHeight: f.imageHeight,
  boundingBoxX1: f.box.x1, boundingBoxY1: f.box.y1, boundingBoxX2: f.box.x2, boundingBoxY2: f.box.y2, sourceType: "machine-learning", deletedAt: null, isVisible: true,
});
