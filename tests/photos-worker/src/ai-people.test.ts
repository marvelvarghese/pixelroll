import { CORE, Faces, pack, placeFaces, unpack, type Owner } from "@photos-worker/ai/cluster";
import { squareAround } from "@photos-worker/ai/people";
import { scheduledAi } from "@photos-worker/ai/enqueue";
import type { AiLibrarySettings, AiModelResults, Face, PeopleChanges, PeopleList, Person } from "@saas/contracts/photos-ai";
import { toImmichId } from "@saas/contracts/immich-ids";
import { expectImmich } from "./immich-schema";
import mlFaces from "./fixtures/immich-ml-faces.json";
import { ADMIN, aiWorld, chat, connect, immichMl, ML, models, OTHER_ORG, OWNER, STRANGER, useModels, VIEWER } from "./ai-world";

useModels();

// Made-up people: a direction in 512 dimensions each, and pictures of them
// that lie a little to the side of it.
function rand(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296 - 0.5;
  };
}
const unit = (v: number[]) => {
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};
const someone = (id: number) => unit(Array.from({ length: 512 }, rand(id * 7919 + 1)));
/** Picture `shot` of person `id`; `off` is how far to the side: 1 puts two pictures at a cosine of about 0.5. */
const picture = (id: number, shot: number, off = 0.4) => {
  const side = unit(Array.from({ length: 512 }, rand(id * 104729 + shot * 15485863 + 3)));
  return unit(someone(id).map((x, i) => x + side[i]! * off));
};
const cosine = (a: number[], b: number[]) => a.reduce((n, x, i) => n + x * b[i]!, 0) / Math.hypot(...a) / Math.hypot(...b);

describe("grouping", () => {
  const group = (pictures: number[][], batch = pictures.length) => {
    const faces = new Faces(512);
    const owners: Owner[] = [];
    let n = 0;
    let queue = pictures.map((p, i) => {
      const v = unpack(pack(p));
      faces.add(i + 1, v);
      owners.push({ person: null, gone: false, quality: 1 });
      return { seq: i + 1, v };
    });
    for (let rounds = 0; queue.length; rounds++) {
      if (rounds > 1000) throw new Error("never ends");
      const r = placeFaces(faces, owners, queue.slice(0, batch), () => `p${++n}`);
      queue = [...queue.slice(batch), ...r.again.map((seq) => ({ seq, v: unpack(pack(pictures[seq - 1]!)) }))];
    }
    return owners.map((o) => o.person);
  };

  it("8-bit embeddings keep every distance to within a hundredth", () => {
    for (let i = 0; i < 40; i++) {
      const [a, b] = [picture(1, i, 0.9), picture(i % 2 ? 1 : 2, i + 50, 0.9)];
      expect(Math.abs(cosine(a, b) - cosine([...unpack(pack(a))], [...unpack(pack(b))]))).toBeLessThan(0.01);
    }
  });

  it("puts each person's pictures together, in any order and any batch size, and leaves strangers out", () => {
    const pictures = [0, 1, 2, 3, 4, 5].flatMap((shot) => [1, 2, 3].map((id) => picture(id, shot)));
    pictures.push(picture(8, 0), picture(9, 0), picture(9, 1)); // seen once and twice: too few to be a person
    for (const batch of [1, 4, 100]) {
      const who = group(pictures, batch);
      for (const id of [0, 1, 2]) expect(new Set([0, 1, 2, 3, 4, 5].map((s) => who[s * 3 + id])).size).toBe(1);
      expect(new Set(who.slice(0, 18)).size).toBe(3);
      expect(who.slice(18)).toEqual([null, null, null]);
    }
  });

  it("follows a chain of likeness the same whether its links come early or late", () => {
    // Someone ageing: each picture is near its neighbours and far from the ends.
    const [a, b] = [someone(1), someone(2)];
    const chain = Array.from({ length: 20 }, (_, i) => unit(a.map((x, k) => x * Math.cos((i / 19) * 1.57) + b[k]! * Math.sin((i / 19) * 1.57))));
    expect(cosine(chain[0]!, chain[19]!)).toBeLessThan(0.1);
    for (const batch of [1, 7, 20]) {
      expect(new Set(group(chain, batch)).size).toBe(1);
      expect(new Set(group([...chain].reverse(), batch)).size).toBe(1);
      expect(new Set(group([...chain.filter((_, i) => i % 2), ...chain.filter((_, i) => i % 2 === 0)], batch)).size).toBe(1);
    }
    expect(CORE).toBe(3);
  });

  it("a face past the index joins someone known and starts nobody", () => {
    const faces = new Faces(512);
    const owners: Owner[] = [0, 1, 2].map((s) => (faces.add(s + 1, unpack(pack(picture(1, s)))), { person: "p1", gone: false, quality: 1 }));
    const r = placeFaces(faces, owners, [{ seq: 90, v: unpack(pack(picture(1, 9))) }, { seq: 91, v: unpack(pack(picture(5, 1))) }], () => "new");
    expect(r).toEqual({ created: [], moved: [{ seq: 90, personId: "p1" }], again: [] });
  });

  it("compares a full index quickly enough for one alarm", () => {
    const faces = new Faces(512);
    const v = unpack(pack(someone(1)));
    const other = unpack(pack(someone(2)));
    for (let i = 0; i < 50_000; i++) faces.add(i, other);
    // CPU time, as the limit is: waiting for a core that other tests hold is not work.
    const before = process.cpuUsage();
    for (let i = 0; i < 10; i++) faces.near(v, () => true);
    const { user, system } = process.cpuUsage(before);
    // 78 comparisons are one round at this size; the limit is 30 s of CPU.
    expect(((user + system) / 1000 / 10) * 78).toBeLessThan(20_000);
  });

  it("cuts a square around a face that stays in the picture", () => {
    const f = { id: "", asset_id: "", person_id: null, image_width: 1000, image_height: 500, x1: 0, y1: 0, x2: 100, y2: 80 };
    expect(squareAround(f, 1000, 500)).toEqual({ left: 0, top: 0, width: 150, height: 150 });
    expect(squareAround({ ...f, x1: 900, x2: 1000, y1: 400, y2: 500 }, 500, 250)).toEqual({ left: 425, top: 175, width: 75, height: 75 });
    expect(squareAround({ ...f, x2: 1000, y2: 500 }, 1000, 500)).toMatchObject({ width: 500, height: 500, top: 0 });
  });
});

type Shot = { id: number; shot: number; at?: number }[];
const found = (shots: Shot, off?: number) =>
  Response.json({
    imageWidth: 1440, imageHeight: 960,
    "facial-recognition": shots.map((s, i) => ({ boundingBox: { x1: (s.at ?? i) * 200 + 10, y1: 100, x2: (s.at ?? i) * 200 + 110, y2: 220 }, score: 0.9, embedding: JSON.stringify(picture(s.id, s.shot, off)) })),
  });

/** A library whose photos show the people of `shots`, one photo each. */
async function family(shots: Shot[]) {
  let next: Shot = [];
  models.set("ml.test", (c) => (c.picture.startsWith("JPEG:") ? found(next) : immichMl(c)));
  const w = aiWorld();
  const { tenantId, libraryId } = await w.setup();
  const c = await connect(w, ML);
  await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { faces: [c.id] }, acknowledged: [c.id] });
  let day = Date.UTC(2026, 0, 1);
  const add = async (s: Shot, over: Record<string, string | number | null> = {}) => {
    next = s;
    const id = await w.photo(tenantId, libraryId, { taken_at: (day += 86_400_000), ...over });
    await w.enqueue(tenantId, id);
    await w.runner.run();
    return id;
  };
  const photos: string[] = [];
  for (const s of shots) photos.push(await add(s));
  await w.grouping.run(5000);
  const list = async (q = "") => (await w.api<PeopleList>("GET", `/libraries/${libraryId}/people${q}`)).data;
  const photosOf = async (p: Person) => (await w.api<{ assetId: string }[]>("GET", `/people/${p.id}/assets`)).data.map((a) => a.assetId);
  const faces = async (asset: string) => (await w.api<Face[]>("GET", `/assets/${asset}/faces`)).data;
  const show = (s: Shot) => void (next = s);
  return { w, tenantId, libraryId, c, add, photos, list, photosOf, faces, show };
}
const two: Shot[] = [[{ id: 1, shot: 0 }], [{ id: 1, shot: 1 }, { id: 2, shot: 0 }], [{ id: 1, shot: 2 }], [{ id: 2, shot: 1 }], [{ id: 1, shot: 3 }, { id: 2, shot: 2 }], [{ id: 7, shot: 0 }]];

describe("people in a library", () => {
  it("reads what Immich's own server says", async () => {
    models.set("ml.test", immichMl);
    const w = aiWorld();
    const { tenantId, libraryId } = await w.setup();
    const c = await connect(w, ML);
    const s = (await w.api<AiLibrarySettings>("PUT", `/libraries/${libraryId}/ai`, { optedIn: true, routes: { faces: [c.id] }, acknowledged: [c.id] })).data;
    expect(s.features).toEqual({ smartSearch: false, ocr: false, captions: false, faces: true });
    const ids = [];
    for (let i = 0; i < 3; i++) {
      ids.push(await w.photo(tenantId, libraryId));
      await w.enqueue(tenantId, ids[i]!);
    }
    await w.runner.run();
    const f = (await w.api<Face[]>("GET", `/assets/${ids[0]}/faces`)).data;
    const b = mlFaces["facial-recognition"][0]!.boundingBox;
    expect(f).toMatchObject([{ imageWidth: mlFaces.imageWidth, imageHeight: mlFaces.imageHeight, box: b, personId: null }]);
    await w.grouping.run(5000);
    expect((await w.api<PeopleList>("GET", `/libraries/${libraryId}/people`)).data).toMatchObject({ total: 1, facesWaiting: 0, people: [{ photos: 3, name: "" }] });
  });

  it("groups faces into people, most photos first, and leaves a stranger out", async () => {
    const { list, photosOf, photos } = await family(two);
    const l = await list();
    expect([l.total, l.hidden, l.facesWaiting, l.people.map((p) => p.photos)]).toEqual([2, 0, 0, [4, 3]]);
    expect(await photosOf(l.people[0]!)).toEqual([photos[4], photos[2], photos[1], photos[0]]);
    expect(await photosOf(l.people[1]!)).toEqual([photos[4], photos[3], photos[1]]);
  });

  it("a new photo joins who it shows, also after the index was lost", async () => {
    const { w, add, list } = await family(two);
    w.grouping.evict();
    await add([{ id: 2, shot: 9 }]);
    await w.grouping.run(5000);
    expect((await list()).people.map((p) => p.photos)).toEqual([4, 4]);
    expect((await list()).total).toBe(2);
  });

  it("names, hides, and finds by name", async () => {
    const { w, list } = await family(two);
    const [a, b] = (await list()).people;
    await w.api("PATCH", `/people/${b!.id}`, { name: "  Grandma Ünal ", birthDate: "1950-02-03", favourite: true });
    await w.api("PATCH", `/people/${a!.id}`, { hidden: true });
    expect((await list()).people).toMatchObject([{ id: b!.id, name: "Grandma Ünal", birthDate: "1950-02-03", favourite: true }]);
    expect(await list()).toMatchObject({ total: 2, hidden: 1 });
    expect((await list("?hidden=1")).people).toHaveLength(2);
    expect((await list("?name=grand")).people).toHaveLength(1);
    for (const bad of [{ name: 5 }, { birthDate: "yesterday" }, { hidden: "yes" }, { color: "red" }, { coverFaceId: "fac_00000000000000000000000000" }]) expect((await w.api("PATCH", `/people/${a!.id}`, bad)).status).toBe(400);
  });

  it("merges two into one, keeping the name and everyone's photos", async () => {
    const { w, list } = await family(two);
    const [a, b] = (await list()).people;
    await w.api("PATCH", `/people/${b!.id}`, { name: "Ana" });
    const m = await w.api<Person>("POST", `/people/${a!.id}:merge`, { ids: [b!.id] });
    expect(m.data).toMatchObject({ id: a!.id, name: "Ana", photos: 5 });
    expect((await list()).total).toBe(1);
    expect((await w.api("GET", `/people/${b!.id}`)).status).toBe(404);
    expect((await w.api("POST", `/people/${a!.id}:merge`, { ids: [a!.id] })).status).toBe(400);
  });

  it("what a person decides stays decided", async () => {
    const { w, list, photos, faces, add } = await family(two);
    const [a, b] = (await list()).people;
    const face = (await faces(photos[2]!))[0]!;
    await w.api("PUT", `/faces/${face.id}`, { personId: b!.id });
    expect((await list()).people.map((p) => [p.id, p.photos])).toEqual([[b!.id, 4], [a!.id, 3]].sort((x, y) => (y[1] as number) - (x[1] as number)));
    const nobody = (await faces(photos[0]!))[0]!;
    await w.api("PUT", `/faces/${nobody.id}`, { personId: null });
    await add([{ id: 1, shot: 20 }]);
    await w.grouping.run(5000);
    expect((await faces(photos[0]!))[0]!.personId).toBeNull();
    expect((await faces(photos[2]!))[0]!.personId).toBe(b!.id);
    // Someone forgotten is not found again.
    await w.api("DELETE", `/people/${b!.id}`);
    await w.grouping.run(5000);
    expect((await list()).people.map((p) => p.id)).toEqual([a!.id]);
  });

  it("another model finds the same faces, and names and people outlive it", async () => {
    const { w, list, libraryId, c, photosOf, show } = await family(two);
    const [a] = (await list()).people;
    await w.api("PATCH", `/people/${a!.id}`, { name: "Bo" });
    const before = await photosOf(a!);
    await w.api("PATCH", `/ai/connections/${c.id}`, { models: { faces: "antelopev2" } });
    expect((await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {})).data).toEqual({ queued: { faces: 6 } });
    // The same boxes, embeddings of another kind. (All photos answer alike here, so look at one.)
    show([{ id: 41, shot: 1, at: 0 }]);
    await w.runner.run();
    await w.grouping.run(5000);
    expect((await w.api<Person>("GET", `/people/${a!.id}`)).data).toMatchObject({ name: "Bo" });
    expect(await photosOf(a!)).toEqual(expect.arrayContaining(before));
    const m = (await w.api<AiModelResults[]>("GET", `/libraries/${libraryId}/ai/results`)).data;
    expect(m).toMatchObject([{ task: "faces", modelId: "immich-ml:antelopev2", count: 6 }]);
  });

  it("deleting a model's faces removes them and the people nobody is left of; the photos stay, and they can be found again", async () => {
    const { w, list, libraryId, photosOf, tenantId, photos } = await family(two);
    const assets = await (await w.index(tenantId)).select("photos_asset");
    expect((await w.api("DELETE", `/libraries/${libraryId}/ai/results?model=immich-ml:buffalo_l&task=faces`)).data).toEqual({ deleted: 6 });
    expect((await list()).total).toBe(0);
    expect(await (await w.index(tenantId)).select("photos_asset")).toEqual(assets);
    expect((await w.api("POST", `/libraries/${libraryId}/ai:reindex`, {})).data).toEqual({ queued: { faces: 6 } });
    await w.runner.run();
    await w.grouping.run(5000);
    const [p] = (await list()).people;
    expect((await photosOf(p!)).length).toBe(photos.length); // every photo answered with the last one's face
  });

  it("two people merged into each other at once stay one person, and nothing is left hanging", async () => {
    const { w, tenantId, list, add } = await family(two);
    const [a, b] = (await list()).people;
    await w.api("PATCH", `/people/${a!.id}`, { name: "Ana" });
    const both = await Promise.all([w.api("POST", `/people/${a!.id}:merge`, { ids: [b!.id] }), w.api("POST", `/people/${b!.id}:merge`, { ids: [a!.id] })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
    expect((await list()).people).toMatchObject([{ name: "Ana", photos: 5 }]);
    // Even if a face did point at nobody, grouping comes to rest.
    await (await w.index(tenantId)).update("photos_face", {}, { person_id: "per_00000000000000000000000000" });
    await add([{ id: 1, shot: 9 }]);
    await w.grouping.run(5000);
  });

  it("what someone decides while a model looks again stands", async () => {
    const { w, tenantId, photos, faces, show } = await family(two);
    const face = (await faces(photos[0]!))[0]!;
    show([{ id: 1, shot: 0 }]);
    const { aiPeople, aiResults, contextForTenant } = await import("@saas/photos-db");
    const ctx = (await contextForTenant(w.env as never, tenantId, "test"))!;
    const people = aiPeople(w.env as never, ctx);
    const s = await w.index(tenantId);
    const [row] = await s.select<Record<string, number & string>>("photos_face", { id: face.id });
    const again = { libraryId: row!.library_id!, assetId: photos[0]!, modelId: "immich-ml:other", imageWidth: row!.image_width!, imageHeight: row!.image_height!, faces: [{ x1: row!.x1!, y1: row!.y1!, x2: row!.x2!, y2: row!.y2!, score: 0.9, embedding: row!.embedding! }] };
    const batch = await people.saveFacesStatements(again, Date.now());
    expect((await w.api("PUT", `/faces/${face.id}`, { personId: null })).status).toBe(200);
    await aiResults(w.env as never, ctx).run(batch);
    expect(await s.select("photos_face", { asset_id: photos[0]! }, { columns: ["id", "person_id", "by_user", "model_id"] })).toEqual([{ id: face.id, person_id: null, by_user: 1, model_id: "immich-ml:other" }]);
  });

  it("finds a name in any script and case, with or without its accents", async () => {
    const { w, list } = await family(two);
    const [a, b] = (await list()).people;
    await w.api("PATCH", `/people/${a!.id}`, { name: "Élodie" });
    await w.api("PATCH", `/people/${b!.id}`, { name: "Иван" });
    for (const [q, id] of [["Élodie", a!.id], ["elodie", a!.id], ["ÉLO", a!.id], ["Иван", b!.id], ["иван", b!.id]]) expect([q, (await list(`?name=${encodeURIComponent(q!)}`)).people.map((p) => p.id)]).toEqual([q, [id]]);
    await w.api("POST", `/people/${a!.id}:merge`, { ids: [b!.id] });
    expect((await list("?name=elodie")).people).toHaveLength(1);
  });

  it("faces stay deletable after their model was replaced and AI switched off", async () => {
    const { w, tenantId, libraryId } = await family(two);
    await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: false, routes: {}, acknowledged: [] });
    await (await w.index(tenantId)).delete("photos_ai_job", { library_id: libraryId });
    const [m] = (await w.api<AiModelResults[]>("GET", `/libraries/${libraryId}/ai/results`)).data;
    expect(m).toMatchObject({ task: "faces", count: 6 });
    expect((await w.api("DELETE", `/libraries/${libraryId}/ai/results?model=${m!.modelId}&task=faces`)).data).toEqual({ deleted: 6 });
    expect((await w.api("GET", `/libraries/${libraryId}/ai/results`)).data).toEqual([]);
  });

  it("no faces are kept when AI was switched off while they were looked for", async () => {
    const { w, tenantId, libraryId, add } = await family([]);
    models.set("ml.test", async () => {
      await w.api("PUT", `/libraries/${libraryId}/ai`, { optedIn: false, routes: {}, acknowledged: [] });
      return found([{ id: 1, shot: 0 }]);
    });
    await add([{ id: 1, shot: 0 }]);
    expect(await (await w.index(tenantId)).select("photos_face")).toEqual([]);
  });

  it("pages through photos from before 1970", async () => {
    const { w, list, add } = await family(two);
    for (let i = 4; i < 7; i++) await add([{ id: 1, shot: i }], { taken_at: -1000 * i });
    await w.grouping.run(5000);
    const [a] = (await list()).people;
    let [n, cursor] = [0, null as string | null];
    do {
      const r = JSON.parse((await w.api("GET", `/people/${a!.id}/assets?limit=1${cursor ? `&cursor=${cursor}` : ""}`)).text) as { data: unknown[]; meta: { cursor: string | null } };
      n += r.data.length;
      cursor = r.meta.cursor;
    } while (cursor);
    expect(n).toBe(7);
  });

  it("a deleted photo's faces go with it, and a person left without any", async () => {
    const { w, list, tenantId, photos } = await family(two);
    const s = await w.index(tenantId);
    for (const id of [photos[1]!, photos[3]!, photos[4]!]) {
      await s.delete("photos_replica", { asset_id: id });
      const d = (await s.first<{ id: string }>("photos_derivative", { asset_id: id }))!;
      await s.delete("photos_replica", { derivative_id: d.id });
      await s.delete("photos_derivative", { id: d.id });
      await s.delete("photos_asset", { id });
    }
    await scheduledAi(w.env as never);
    expect(await list()).toMatchObject({ total: 1, people: [{ photos: 2 }] });
  });

  it("trashed, hidden and locked photos do not count, and are not a person's picture", async () => {
    const { w, list, tenantId, photos, photosOf } = await family(two);
    const s = await w.index(tenantId);
    const [a, b] = (await list()).people;
    await s.update("photos_asset", { id: photos[4]! }, { visibility: "locked" });
    await s.update("photos_asset", { id: photos[1]! }, { trashed_at: 1 });
    expect((await list()).people.map((p) => p.photos)).toEqual([2, 1]);
    expect(await photosOf(a!)).toEqual([photos[2], photos[0]]);
    await s.update("photos_asset", { id: photos[3]! }, { visibility: "hidden" });
    expect((await list()).people.map((p) => p.id)).toEqual([a!.id]);
    w.reads.length = 0;
    expect((await w.api("GET", `/people/${b!.id}/thumbnail`)).status).toBe(404);
    expect(w.reads).toEqual([]);
  });

  it("a person's picture is cut from a preview", async () => {
    const { w, list } = await family(two);
    const [a] = (await list()).people;
    w.reads.length = 0;
    const { route } = await import("@photos-worker/router");
    const res = await route(new Request(`https://photos.internal/v1/organizations/org_588df0a755204f96a6bf0da326e9daa0/photos/people/${a!.id}/thumbnail`, { headers: { "x-actor-subject-id": OWNER } }), w.env as never);
    expect([res.status, res.headers.get("content-type")]).toEqual([200, "image/webp"]);
    expect(await res.text()).toContain('"width":250,"height":250,"fit":"cover"');
    expect(w.reads.every((p) => p.endsWith("/preview.webp"))).toBe(true);
  });

  it("belongs to its library: its viewers look, its editors change, and nobody else knows of it", async () => {
    const { w, tenantId, list, libraryId, photos, faces } = await family(two);
    await w.setup(OTHER_ORG, STRANGER);
    const [a, b] = (await list()).people;
    const face = (await faces(photos[0]!))[0]!;
    const all = [
      ["GET", `/libraries/${libraryId}/people`], ["GET", `/libraries/${libraryId}/people:changes?entity=face`], ["GET", `/people/${a!.id}`], ["GET", `/people/${a!.id}/assets`], ["GET", `/people/${a!.id}/thumbnail`], ["GET", `/assets/${photos[0]}/faces`],
      ["POST", `/libraries/${libraryId}/people`, { name: "x" }], ["PATCH", `/people/${a!.id}`, { name: "x" }], ["DELETE", `/people/${a!.id}`], ["POST", `/people/${a!.id}:merge`, { ids: [b!.id] }], ["PUT", `/faces/${face.id}`, { personId: b!.id }],
    ] as [string, string, unknown?][];
    const refused = async (who: { actor: string; org?: string }, tries: typeof all, status: number) => {
      for (const [m, p, body] of tries) expect([m, p, (await w.api(m, p, body, who)).status]).toEqual([m, p, status]);
    };
    // Running the workspace does not show someone's family to anyone.
    for (const who of [{ actor: ADMIN }, { actor: VIEWER }, { actor: STRANGER }, { actor: STRANGER, org: OTHER_ORG }]) await refused(who, all, 404);
    await (await w.control(tenantId)).insert("photos_library_member", { library_id: libraryId, user_id: VIEWER, role: "viewer" });
    await refused({ actor: VIEWER }, all.slice(6), 403);
    expect((await w.api("GET", `/people/${a!.id}`, undefined, { actor: VIEWER })).status).toBe(200);
    expect((await list()).people.map((p) => p.name)).toEqual(["", ""]);
    // Who is in a locked photo is for its owner alone.
    const s = await w.index(tenantId);
    expect((await w.api("GET", `/assets/${photos[0]}/faces`, undefined, { actor: VIEWER })).status).toBe(200);
    await s.update("photos_asset", { id: photos[0]! }, { visibility: "locked" });
    expect((await w.api("GET", `/assets/${photos[0]}/faces`, undefined, { actor: VIEWER })).status).toBe(404);
    expect((await w.api("GET", `/assets/${photos[0]}/faces`)).status).toBe(200);
    // Nor does the feed of a member's device say it; and when it is unlocked, the feed does again.
    await s.update("photos_asset", { id: photos[0]! }, { visibility: "timeline" });
    type Feed = { now: Record<string, Face>; cursor: number; changes: { id: string }[] };
    const feed = async (actor: string, after = 0) => (await w.api<Feed>("GET", `/libraries/${libraryId}/people:changes?entity=face&after=${after}`, undefined, { actor })).data;
    const before = await feed(VIEWER);
    const shown = (f: Feed) => Object.values(f.now).filter((x) => x.assetId === photos[0]).length;
    expect(shown(before)).toBe(1);
    await w.api("POST", "/assets:update", { assetIds: [photos[0]], visibility: "locked" });
    const [theirs, mine] = [await feed(VIEWER, before.cursor), await feed(OWNER, before.cursor)];
    expect([theirs.changes.length, shown(theirs), shown(mine), shown(await feed(VIEWER))]).toEqual([1, 0, 1, 0]);
    await w.api("POST", "/assets:update", { assetIds: [photos[0]], visibility: "timeline" });
    expect(shown(await feed(VIEWER, theirs.cursor))).toBe(1);
    // An editor of the library may, whatever they are in the workspace.
    await (await w.control(tenantId)).update("photos_library_member", { library_id: libraryId, user_id: VIEWER }, { role: "editor" });
    expect((await w.api("PATCH", `/people/${a!.id}`, { name: "Ana" }, { actor: VIEWER })).status).toBe(200);
  });

  it("when a photo is locked its faces are gone for everyone but its owner, who already had them too, and come back", async () => {
    const { w, tenantId, libraryId, list, photos, faces } = await family(two);
    await (await w.control(tenantId)).insert("photos_library_member", { library_id: libraryId, user_id: VIEWER, role: "editor" });
    const [ana] = (await list()).people;
    const face = (await faces(photos[0]!))[0]!;
    await w.api("PATCH", `/people/${ana!.id}`, { coverFaceId: face.id });
    /** A device of someone's, that follows both feeds and keeps what it is told. */
    const device = (actor: string) => {
      const [held, at] = [new Map<string, Face | Person>(), { person: 0, face: 0 }];
      return async () => {
        for (const entity of ["person", "face"] as const) {
          const d = (await w.api<PeopleChanges>("GET", `/libraries/${libraryId}/people:changes?entity=${entity}&after=${at[entity]}`, undefined, { actor })).data;
          at[entity] = d.cursor;
          for (const c of d.changes) if (c.op === "delete") held.delete(c.id); else held.set(c.id, d.now[c.id]!);
        }
        return { face: held.has(face.id), cover: (held.get(ana!.id) as Person).coverFaceId, all: held.size };
      };
    };
    const [mine, theirs, late] = [device(OWNER), device(VIEWER), device(VIEWER)];
    const seen = { face: true, cover: face.id, all: 10 };
    expect([await mine(), await theirs()]).toEqual([seen, seen]);
    const lock = async (visibility: string) => expect((await w.api("POST", "/assets:update", { assetIds: [photos[0]], visibility })).status).toBe(200);
    await lock("locked");
    const gone = { face: false, cover: null, all: 9 };
    expect([await mine(), await theirs(), await late()]).toEqual([seen, gone, gone]);
    // Nor by its id, to look at or to give to someone.
    const as = { actor: VIEWER };
    expect((await w.api("PUT", `/faces/${face.id}`, { personId: null }, as)).status).toBe(404);
    expect((await w.api("PATCH", `/people/${ana!.id}`, { coverFaceId: face.id }, as)).status).toBe(400);
    expect((await w.api<Person>("GET", `/people/${ana!.id}`, undefined, as)).data.coverFaceId).toBeNull();
    expect((await w.api<Person>("GET", `/people/${ana!.id}`)).data.coverFaceId).toBe(face.id);
    await lock("timeline");
    expect([await mine(), await theirs(), await late()]).toEqual([seen, seen, seen]);
    // Archiving hides nothing, so it is no news.
    await lock("archive");
    const d = (await w.api<PeopleChanges>("GET", `/libraries/${libraryId}/people:changes?entity=face&after=0`)).data;
    await lock("timeline");
    expect((await w.api<PeopleChanges>("GET", `/libraries/${libraryId}/people:changes?entity=face&after=${d.cursor}`)).data.changes).toEqual([]);
  });

  it("someone who is only in a locked photo is not there for anyone but its owner", async () => {
    const { w, tenantId, libraryId, list, photos, faces } = await family(two);
    await (await w.control(tenantId)).insert("photos_library_member", { library_id: libraryId, user_id: VIEWER, role: "editor" });
    const as = { actor: VIEWER };
    const theirs = async (q = "") => (await w.api<PeopleList>("GET", `/libraries/${libraryId}/people${q}`, undefined, as)).data;
    const [ana] = (await list()).people;
    const by = async (name: string) => (await w.api<Person>("POST", `/libraries/${libraryId}/people`, { name })).data;
    const [secret, handmade] = [await by("Secret"), await by("No photo yet")];
    const stranger = (await faces(photos[5]!))[0]!;
    await w.api("PUT", `/faces/${stranger.id}`, { personId: secret.id });
    expect(await theirs()).toMatchObject({ total: 4 });
    let after = 0;
    const news = async () => {
      const d = (await w.api<PeopleChanges>("GET", `/libraries/${libraryId}/people:changes?entity=person&after=${after}`, undefined, as)).data;
      after = d.cursor;
      return Object.fromEntries(d.changes.map((c) => [c.id, c.op]));
    };
    expect((await news())[secret.id]).toBe("upsert");

    const lock = (visibility: string) => w.api("POST", "/assets:update", { assetIds: [photos[5]], visibility });
    await lock("locked");
    expect(await theirs()).toMatchObject({ total: 3 });
    expect((await theirs()).people.map((p) => p.name)).toEqual(["No photo yet", "", ""]);
    expect((await theirs("?name=secret")).people).toEqual([]);
    expect(await news()).toEqual({ [secret.id]: "delete" });
    after = 0;
    expect(await news()).toMatchObject({ [secret.id]: "delete", [ana!.id]: "upsert", [handmade.id]: "upsert" });
    const tries: [string, string, unknown?][] = [
      ["GET", `/people/${secret.id}`], ["GET", `/people/${secret.id}/assets`], ["GET", `/people/${secret.id}/thumbnail`], ["PATCH", `/people/${secret.id}`, { name: "x" }], ["DELETE", `/people/${secret.id}`],
      ["POST", `/people/${secret.id}:merge`, { ids: [ana!.id] }], ["POST", `/people/${ana!.id}:merge`, { ids: [secret.id] }], ["PUT", `/faces/${(await faces(photos[0]!))[0]!.id}`, { personId: secret.id }],
    ];
    for (const [m, p, body] of tries) expect([m, p, (await w.api(m, p, body, as)).status]).toEqual([m, p, 404]);
    // The owner still has them.
    expect((await w.api<Person>("GET", `/people/${secret.id}`)).data.name).toBe("Secret");
    expect(await list()).toMatchObject({ total: 4 });

    // Seen in a photo everyone can see, or brought back, they are there again.
    const shared = (await faces(photos[0]!))[0]!;
    await w.api("PUT", `/faces/${shared.id}`, { personId: secret.id });
    expect((await news())[secret.id]).toBe("upsert");
    await w.api("PUT", `/faces/${shared.id}`, { personId: ana!.id });
    expect((await news())[secret.id]).toBe("delete");
    await lock("timeline");
    expect(await news()).toEqual({ [secret.id]: "upsert" });
  });

  it("deleting a photo for good takes its faces with it, and whoever was only there", async () => {
    const { w, tenantId, libraryId, list, photos, faces } = await family(two);
    const only = (await w.api<Person>("POST", `/libraries/${libraryId}/people`, { name: "Only here" })).data;
    const face = (await faces(photos[5]!))[0]!;
    await w.api("PUT", `/faces/${face.id}`, { personId: only.id });
    expect((await list()).total).toBe(3);
    const at = async (entity: string, after = 0) => (await w.api<PeopleChanges>("GET", `/libraries/${libraryId}/people:changes?entity=${entity}&after=${after}`)).data;
    const [f, p] = [(await at("face")).cursor, (await at("person")).cursor];
    for (const act of ["trash", "delete"]) expect((await w.api("POST", `/assets:${act}`, { assetIds: [photos[5]] })).data).toMatchObject({ changed: [photos[5]] });
    const s = await w.index(tenantId);
    // No cron has run.
    expect(await s.select("photos_face", { asset_id: photos[5]! })).toEqual([]);
    expect(await s.select("photos_face")).toHaveLength(8 - 1);
    expect((await at("face", f)).changes).toMatchObject([{ id: face.id, op: "delete" }]);
    expect((await at("person", p)).changes).toMatchObject([{ id: only.id, op: "delete" }]);
    expect((await w.api("GET", `/people/${only.id}`)).status).toBe(404);
    expect((await list()).people).toHaveLength(2);
  });

  it("no faces are looked for in a library that did not ask", async () => {
    models.set("llm.test", chat());
    const w = aiWorld();
    const { tenantId, libraryId } = await w.setup();
    await connect(w, ML);
    await w.enqueue(tenantId, await w.photo(tenantId, libraryId));
    await w.runner.run();
    expect(await (await w.index(tenantId)).select("photos_face")).toEqual([]);
  });
});

describe("in the Immich app", () => {
  type P = { id: string; name: string | null; isHidden: boolean };
  type Line = { type: string; data: Record<string, unknown>; ack: string };

  it("lists, shows, changes and merges people in the pinned release's shapes", async () => {
    const { w, list, photos } = await family(two);
    const phone = await w.phone();
    const [a, b] = (await list()).people;
    const all = await phone<{ people: P[]; total: number }>("GET", "/people");
    expectImmich("PeopleResponseDto", all.json);
    expect([all.json.people.map((p) => p.id), all.json.total]).toEqual([[toImmichId(a!.id), toImmichId(b!.id)], 2]);
    expect((await phone<{ people: P[]; hasNextPage: boolean }>("GET", "/people?size=1&page=2")).json).toMatchObject({ people: [{ id: toImmichId(b!.id) }], hasNextPage: false });

    const A = `/people/${toImmichId(a!.id)}`;
    const named = await phone<P>("PATCH", A, { name: "Ana", birthDate: "1990-05-06", featureFaceAssetId: toImmichId(photos[2]!) });
    expectImmich("PersonResponseDto", named.json);
    expect(named.json).toMatchObject({ name: "Ana", birthDate: "1990-05-06" });
    expect((await phone("PATCH", A, { featureFaceAssetId: toImmichId(photos[3]!) })).status).toBe(400);
    const stats = await phone("GET", `${A}/statistics`);
    expectImmich("PersonStatisticsResponseDto", stats.json);
    expect(stats.json).toEqual({ assets: 4 });
    expect((await phone("GET", `${A}/thumbnail`)).type).toBe("image/webp");
    expect((await phone<P[]>("GET", "/search/person?name=an")).json.map((p) => p.name)).toEqual(["Ana"]);

    const faces = await phone<{ id: string; person: P | null }[]>("GET", `/faces?id=${toImmichId(photos[1]!)}`);
    for (const f of faces.json) expectImmich("AssetFaceResponseDto", f);
    expect(faces.json.map((f) => f.person?.id)).toEqual([toImmichId(a!.id), toImmichId(b!.id)]);

    // Photo 2 is given to b, face by face and then by photo.
    const mine = (await phone<{ id: string }[]>("GET", `/faces?id=${toImmichId(photos[2]!)}`)).json[0]!;
    expect((await phone("PUT", `/faces/${toImmichId(b!.id)}`, { id: mine.id })).status).toBe(200);
    expect((await list()).people.map((p) => p.photos)).toEqual([3, 4]);
    await phone("PUT", `${A}/reassign`, { data: [{ assetId: toImmichId(photos[2]!), personId: toImmichId(b!.id) }] });
    expect((await list()).people.map((p) => p.photos)).toEqual([4, 3]);

    const merged = await phone<{ success: boolean }[]>("POST", "/people/merge", { ids: [toImmichId(a!.id), toImmichId(b!.id), "00000000-0000-0000-0000-000000000000"] });
    for (const m of merged.json) expectImmich("BulkIdResponseDto", m);
    expect(merged.json.map((m) => m.success)).toEqual([true, true, false]);
    expect(await list()).toMatchObject({ total: 1, people: [{ name: "Ana", photos: 5 }] });
    expect((await phone("DELETE", A)).status).toBe(204);
    expect((await phone("GET", A)).status).toBe(400);
  });

  it("shows who is in a photo, and in the timeline of each of them", async () => {
    const { w, list, photos } = await family(two);
    const phone = await w.phone();
    const [a, b] = (await list()).people.map((p) => toImmichId(p.id));
    const page = async () => (await phone<{ people: P[] }>("GET", `/assets/${toImmichId(photos[1]!)}`)).json;
    expectImmich("AssetResponseDto", await page());
    expect((await page()).people.map((p) => p.id).sort()).toEqual([a, b].sort());
    await phone("PATCH", `/people/${b}`, { isHidden: true });
    expect((await page()).people.map((p) => p.id)).toEqual([a]);
    // A visitor with a link is not told who is in it.
    const link = (await phone<{ key: string }>("POST", "/shared-links", { type: "INDIVIDUAL", assetIds: [toImmichId(photos[1]!)] })).json;
    const visit = await w.app(`/assets/${toImmichId(photos[1]!)}?key=${link.key}`, {});
    expect([visit.status, ((await visit.json()) as { people: P[] }).people]).toEqual([200, []]);
    for (const path of ["/people", `/people/${a}`, `/people/${a}/thumbnail`, `/faces?id=${toImmichId(photos[1]!)}`]) expect((await w.app(`${path}${path.includes("?") ? "&" : "?"}key=${link.key}`, {})).status).toBe(403);
    const months = (await phone<{ count: number }[]>("GET", `/timeline/buckets?personId=${b}`)).json;
    expect(months.reduce((n, m) => n + m.count, 0)).toBe(3);
  });

  it("nobody outside its libraries, and no other server, knows of a person", async () => {
    const { w, tenantId, libraryId, list, photos } = await family(two);
    const phone = await w.phone();
    const [a] = (await list()).people;
    const A = toImmichId(a!.id);
    expect((await phone("GET", `/people/${A}`)).status).toBe(200);
    // Someone who is let into nothing gets nothing for asking by person, or by what is written in photos.
    const total = async (body: object, actor: string) => (await w.api<{ total: number }>("POST", "/search:count", body, { actor })).data.total;
    expect([await total({ personIds: [a!.id] }, OWNER), await total({ personIds: [a!.id] }, ADMIN), await total({ textInPhoto: "blue" }, ADMIN)]).toEqual([4, 0, 0]);
    // A partner sees the photos, and not who is in them.
    await (await w.index(tenantId)).insert("photos_partner", { sharer_id: OWNER, shared_with_id: ADMIN, in_timeline: 1, created_at: 1 });
    expect([await total({ partners: true }, ADMIN), await total({ partners: true, personIds: [a!.id] }, ADMIN)]).toEqual([6, 0]);
    // The library leaves the server: its people do too, whoever asks.
    await (await w.control(tenantId)).delete("immich_server_library", { library_id: libraryId });
    const face = (await w.api<Face[]>("GET", `/assets/${photos[0]}/faces`)).data[0]!;
    for (const [method, path, body] of [
      ["GET", `/people/${A}`], ["PATCH", `/people/${A}`, { name: "X" }], ["DELETE", `/people/${A}`], ["GET", `/people/${A}/statistics`], ["GET", `/people/${A}/thumbnail`], ["DELETE", "/people", { ids: [A] }],
      ["PUT", `/people/${A}/reassign`, { data: [] }], ["GET", `/faces?id=${toImmichId(photos[0]!)}`], ["PUT", `/faces/${A}`, { id: toImmichId(face.id) }], ["POST", "/people", { name: "X" }],
    ] as const) expect([method, path, (await phone(method, path, body)).status]).toEqual([method, path, 400]);
    expect((await phone<{ people: P[] }>("GET", "/people")).json.people).toEqual([]);
    expect((await list()).people.map((p) => p.name)).toEqual(["", ""]);
  });

  it("finds photos of everyone asked for, together with text", async () => {
    const { w, list, photos } = await family(two);
    const phone = await w.phone();
    const [a, b] = (await list()).people.map((p) => toImmichId(p.id));
    const search = async (body: Record<string, unknown>) => {
      const r = await phone<{ assets: { items: { id: string }[] } }>("POST", "/search/metadata", { visibility: "timeline", page: 1, size: 1000, ...body });
      expectImmich("SearchResponseDto", r.json);
      return r.json.assets.items.map((x) => x.id);
    };
    expect(await search({ personIds: [a] })).toEqual([4, 2, 1, 0].map((i) => toImmichId(photos[i]!)));
    expect(await search({ personIds: [a, b] })).toEqual([4, 1].map((i) => toImmichId(photos[i]!)));
    expect(await search({ personIds: [a], ocr: "anything" })).toEqual([]);
  });

  it("a locked photo's faces, and whoever is only in it, leave everyone else's phone and come back", async () => {
    const { w, tenantId, libraryId, photos, faces } = await family(two);
    await (await w.control(tenantId)).insert("photos_library_member", { library_id: libraryId, user_id: VIEWER, role: "viewer" });
    const face = (await faces(photos[5]!))[0]!;
    const secret = (await w.api<Person>("POST", `/libraries/${libraryId}/people`, { name: "Secret" })).data;
    await w.api("PUT", `/faces/${face.id}`, { personId: secret.id });
    const [P, F] = [toImmichId(secret.id), toImmichId(face.id)];
    const mine = await w.phone();
    const theirs = await w.phone({ actor: VIEWER, email: "them@example.com" });
    /** What a phone is told since last time about that person and that face; it acks everything, as the app does. */
    const news = async (phone: typeof mine, reset = false) => {
      const text = (await phone("POST", "/sync/stream", { types: ["PeopleV1", "AssetFacesV3"], reset })).text;
      const lines = text.trim().split("\n").map((l) => JSON.parse(l) as Line);
      expect((await phone("POST", "/sync/ack", { acks: lines.map((l) => l.ack) })).status).toBe(204);
      expect(lines.at(-1)!.type).toBe("SyncCompleteV1");
      return lines.filter((l) => [l.data.id, l.data.personId, l.data.assetFaceId].some((id) => id === P || id === F)).map((l) => l.type).sort();
    };
    const [there, gone] = [["AssetFaceV3", "PersonV1"], ["AssetFaceDeleteV1", "PersonDeleteV1"]];
    expect([await news(mine), await news(theirs)]).toEqual([there, there]);
    const lock = (visibility: string) => w.api("POST", "/assets:update", { assetIds: [photos[5]], visibility });
    await lock("locked");
    expect([await news(mine), await news(theirs)]).toEqual([there, gone]);
    expect([await news(mine), await news(theirs)]).toEqual([[], []]);
    expect((await theirs("GET", `/people/${P}`)).status).toBe(400);
    expect((await theirs<{ people: P[] }>("GET", "/people?withHidden=true")).json.people.map((p) => p.id)).not.toContain(P);
    expect((await mine("GET", `/people/${P}`)).status).toBe(200);
    // A phone that starts over is not told either.
    expect(await news(theirs, true)).toEqual(gone);
    await lock("timeline");
    expect([await news(mine), await news(theirs)]).toEqual([there, there]);
  });

  it("streams people and faces, then only what changed, and turns the People page on", async () => {
    const { w, tenantId, libraryId, list } = await family(two);
    const phone = await w.phone();
    const stream = async (types: string[], reset = false) => (await phone("POST", "/sync/stream", { types, reset })).text.trim().split("\n").map((l) => JSON.parse(l) as Line);
    const types = ["AssetsV2", "PeopleV1", "AssetFacesV3"];
    const lines = await stream(types);
    const of = (t: string, ls: Line[] = lines) => ls.filter((l) => l.type === t);
    expect([of("AssetV2").length, of("PersonV1").length, of("AssetFaceV3").length]).toEqual([6, 2, 8]);
    for (const l of of("PersonV1")) expectImmich("SyncPersonV1", l.data);
    for (const l of of("AssetFaceV3")) expectImmich("SyncAssetFaceV3", l.data);
    // Every person's cover is a face the app was given, and is theirs.
    for (const l of of("PersonV1")) expect(of("AssetFaceV3").find((f) => f.data.id === l.data.faceAssetId)?.data.personId).toBe(l.data.id);
    expect((await phone("POST", "/sync/ack", { acks: lines.map((l) => l.ack) })).status).toBe(204);
    expect((await stream(types)).map((l) => l.type)).toEqual(["SyncCompleteV1"]);

    const [a, b] = (await list()).people;
    await w.api("POST", `/people/${a!.id}:merge`, { ids: [b!.id] });
    const next = await stream(types);
    expect(of("PersonDeleteV1", next).map((l) => l.data)).toEqual([{ personId: toImmichId(b!.id) }]);
    expectImmich("SyncPersonDeleteV1", of("PersonDeleteV1", next)[0]!.data);
    expect(of("PersonV1", next).map((l) => l.data.id)).toEqual([toImmichId(a!.id)]);
    expect(of("AssetFaceV3", next)).toHaveLength(3);
    expect(of("AssetFaceV3", next).every((l) => l.data.personId === toImmichId(a!.id))).toBe(true);
    expect(of("PersonV1", await stream(["PeopleV1"], true))).toHaveLength(1);

    expect((await phone("GET", "/server/features")).json).toMatchObject({ facialRecognition: true, smartSearch: false });
    expect((await phone<{ people: { enabled: boolean } }>("GET", "/users/me/preferences")).json.people.enabled).toBe(true);
    // Someone who is not in the library gets none of it, and the rest of their app still works.
    await (await w.control(tenantId)).delete("photos_library_member", { library_id: libraryId, user_id: OWNER });
    expect((await stream(types)).map((l) => l.type)).toEqual(["SyncResetV1"]); // what the phone has is no longer theirs to see
    expect((await stream(["PeopleV1", "AssetFacesV3"], true)).map((l) => l.type)).toEqual(["SyncCompleteV1"]);
    expect((await phone<{ people: P[] }>("GET", "/people")).json.people).toEqual([]);
    expect((await phone("GET", "/search/person?name=a")).json).toEqual([]);
    expect((await phone("GET", `/people/${toImmichId(a!.id)}`)).status).toBe(400);
    expect((await phone<{ people: { enabled: boolean } }>("GET", "/users/me/preferences")).json.people.enabled).toBe(false);
  });
});
