import { fromImmichId, toImmichId } from "@saas/contracts/immich-ids";
import { aiPeople, aiResults, contextForTenant, type AiPeople } from "@saas/photos-db";
import { pass, restoreGlobals } from "./hub-world";
import { phone, type Phone } from "./immich-phone";
import { ANN, immichWorld, OWNER, uuidOf } from "./immich-world";

// PXK-10: two people with three phones, who back up, edit, share and delete in
// any order while their phones sync when they like and lose the connection
// half way. In the end every phone has what the server says, and no phone was
// told to trash a picture that its owner did not delete.

afterEach(restoreGlobals);

type Asset = { id: string; ownerId: string; isFavorite: boolean; isTrashed: boolean; visibility: string; exifInfo: { description: string | null }; stack: { id: string } | null };
type Album = { id: string; albumName: string; albumUsers: { user: { id: string }; role: string }[] };

/** The same numbers every time for one seed. */
function dice(seed: number) {
  let s = seed >>> 0;
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  return { below: (n: number) => Math.floor(next() * n), pick: <T>(all: T[]): T | undefined => all[Math.floor(next() * all.length)] };
}

async function play(seed: number, turns: number) {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const { below, pick } = dice(seed);
  const model = (await contextForTenant(w.env as never, w.tenantId, "model"))!;
  const found = aiPeople(w.env as never, model);
  /** A model looks at a photo, and someone says or changes who is in it. */
  const look = async (me: { user: string; app: <T>(path: string, method?: string, body?: unknown) => Promise<{ body: T }> }, uuid: string) => {
    const [libraryId, assetId] = [await w.libraryOf(me.user), fromImmichId(uuid, "ast")!];
    const faces = Array.from({ length: below(3) }, (_, i) => ({ x1: i * 100, y1: 0, x2: i * 100 + 50, y2: 50, score: 0.9, embedding: "" }));
    await aiResults(w.env as never, model).run(await found.saveFacesStatements({ libraryId, assetId, modelId: "m", imageWidth: 1000, imageHeight: 1000, faces }, Date.now()));
    const [known, inIt] = [await found.people(libraryId, { hidden: true, limit: 100, offset: 0 }), await found.facesOf(assetId)];
    const [a, b] = [pick(known), pick(known)];
    const what = below(5);
    if (what < 2 || !a || !b) await me.app("/people", "POST", { name: `p${known.length}` });
    else if (what === 2 && a !== b) await me.app("/people/merge", "POST", { ids: [a.id, b.id].map(toImmichId) });
    else if (what === 3) await me.app(`/people/${toImmichId(a.id)}`, "PUT", { isHidden: below(2) === 0 });
    else if (below(4) === 0) await me.app(`/people/${toImmichId(a.id)}`, "DELETE");
    const who = pick(await found.people(libraryId, { hidden: true, limit: 100, offset: 0 }));
    for (const f of inIt) if (who) await me.app(`/faces/${toImmichId(who.id)}`, "PUT", { id: toImmichId(f.id) });
  };
  const people = await Promise.all([OWNER, ANN].map(async (user, i) => {
    const token = await w.signIn(user, server, "home");
    const phones = [phone(w, "home", token, { prunes: i === 1 }), ...(i === 0 ? [phone(w, "home", await w.signIn(user, server, "home"), { prunes: true })] : [])];
    const app = async <T>(path: string, method = "GET", body?: unknown) => {
      const r = await w.app<T>("home", token, path, { method, ...(body === undefined ? {} : { body }) });
      if (r.status >= 500) throw new Error(`${method} ${path}: ${r.status}`);
      return r;
    };
    return { user, uuid: uuidOf(user), token, phones, app, photos: [] as string[], albums: [] as string[], stacks: [] as string[], erased: new Set<string>() };
  }));
  const log: string[] = [];
  for (let turn = 0; turn < turns; turn++) {
    pass(90_000); // so that what is new by its time is really new
    const me = pick(people)!;
    const other = people.find((p) => p !== me)!;
    const [a, b] = [pick(me.photos), pick(me.photos)];
    const album = pick([...me.albums, ...other.albums]);
    const what = below(20);
    log.push(`${turn}: ${me === people[0] ? "owner" : "ann"} ${what}`);
    if (what < 4 || !a || !b) me.photos.push(await w.backUp("home", me.token));
    else if (what === 4) await me.app(`/assets/${a}`, "PUT", { isFavorite: below(2) === 0, description: `d${turn}` });
    else if (what === 5) await me.app("/assets", "PUT", { ids: [...new Set([a, b])], visibility: pick(["archive", "timeline"]) });
    else if (what === 6) await me.app("/assets", "DELETE", { ids: [a] });
    else if (what === 7) {
      await me.app("/assets", "DELETE", { ids: [a], force: true });
      me.erased.add(a);
      me.photos = me.photos.filter((x) => x !== a);
    } else if (what === 8) await me.app("/trash/restore", "POST");
    else if (what === 9) me.albums.push((await me.app<Album>("/albums", "POST", { albumName: `t${turn}`, assetIds: [a], ...(below(2) ? { albumUsers: [{ userId: other.uuid, role: pick(["editor", "viewer"]) }] } : {}) })).body.id);
    else if (what === 10 && album) await me.app(`/albums/${album}/assets`, "PUT", { ids: [...new Set([a, b])] });
    else if (what === 11 && album) await me.app(`/albums/${album}/assets`, "DELETE", { ids: [a] });
    else if (what === 12 && album) await me.app(`/albums/${album}/users`, "PUT", { albumUsers: [{ userId: other.uuid, role: "viewer" }] });
    else if (what === 13 && album) await me.app(`/albums/${album}/user/${other.uuid}`, "DELETE");
    else if (what === 14 && album) await me.app(`/albums/${album}`, "PATCH", { albumName: `n${turn}` });
    else if (what === 15 && album && below(3) === 0) await me.app(`/albums/${album}`, "DELETE");
    else if (what === 16) await (below(3) ? me.app("/partners", "POST", { sharedWithId: other.uuid }).then(() => other.app(`/partners/${me.uuid}`, "PUT", { inTimeline: below(4) > 0 })) : me.app(`/partners/${other.uuid}`, "DELETE"));
    else if (what === 17 && a !== b) {
      const s = await me.app<{ id: string }>("/stacks", "POST", { assetIds: [a, b] });
      if (s.status === 201) me.stacks.push(s.body.id);
    } else if (what === 18 && me.stacks.length) await me.app(`/stacks/${pick(me.stacks)}`, "DELETE");
    else if (what === 19) await w.run();
    if (a && me.photos.includes(a) && below(4) === 0) await look(me, a);
    // One of the phones syncs, now and then until its connection breaks.
    if (below(3) === 0) {
      const p = pick([...me.phones, ...other.phones])!;
      await p.sync({ batch: 1 + below(9), ...(below(2) ? { stopAfter: below(25) } : {}) }).catch((err: Error) => {
        throw new Error(`seed ${seed}, ${log.slice(-6).join("; ")}: ${err.message}`);
      });
    }
  }
  return { w, people, found };
}

type Person = Awaited<ReturnType<typeof play>>["people"][number];

/** What a phone has, beside what the server says it should. */
async function compare(me: Person, p: Phone, found: AiPeople, libraryId: string) {
  const persons = await found.people(libraryId, { hidden: true, limit: 1000, offset: 0 });
  expect([...p.persons].map(([id, x]) => `${id} ${x.name} ${x.isHidden}`).sort()).toEqual(persons.map((x) => `${toImmichId(x.id)} ${x.name} ${x.hidden === 1}`).sort());
  for (const uuid of me.photos) {
    const faces = await found.facesOf(fromImmichId(uuid, "ast")!);
    expect([...p.faces].flatMap(([id, f]) => (f.assetId === uuid ? [`${id} ${f.personId}`] : [])).sort()).toEqual(faces.map((f) => `${toImmichId(f.id)} ${f.person_id && toImmichId(f.person_id)}`).sort());
  }
  const own = (await me.app<{ assets: { items: Asset[] } }>("/search/metadata", "POST", { withDeleted: true, size: 1000 })).body.assets.items.filter((a) => a.ownerId === me.uuid);
  const is = (a: { id: string; isFavorite: boolean; visibility: string }, trashed: boolean, words: string | null, stack: string | null) => [a.id, a.isFavorite, a.visibility, trashed, words || null, stack].join(" ");
  expect(p.own(me.uuid).map((a) => is(a, a.deletedAt !== null, p.exifs.get(a.id)!.description, a.stackId)).sort()).toEqual(own.map((a) => is(a, a.isTrashed, a.exifInfo.description, a.stack?.id ?? null)).sort());

  const albums = (await me.app<Album[]>("/albums")).body;
  expect([...p.albums].map(([id, a]) => `${id} ${a.name}`).sort()).toEqual(albums.map((a) => `${a.id} ${a.albumName}`).sort());
  for (const a of albums) {
    const inside = (await me.app<{ assets: { items: Asset[] } }>("/search/metadata", "POST", { albumIds: [a.id], size: 1000 })).body.assets.items.map((x) => x.id).sort();
    expect([a.albumName, p.in(a.id)]).toEqual([a.albumName, inside]);
    expect(p.people(a.id)).toEqual(a.albumUsers.map((x) => `${x.user.id} ${x.role}`).sort());
  }
  // The timeline the app draws, and the one the API gives. Which of a partner's
  // photos are stacked is not told, so the phone shows each of theirs.
  const timeline = async (q: string) => {
    const shown: string[] = [];
    for (const m of (await me.app<{ timeBucket: string }[]>(`/timeline/buckets?visibility=timeline&${q}`)).body) shown.push(...(await me.app<{ id: string[] }>(`/timeline/bucket?visibility=timeline&${q}&timeBucket=${m.timeBucket}`)).body.id);
    return shown;
  };
  const partners = (await me.app<{ id: string; inTimeline: boolean }[]>("/partners?direction=shared-with")).body.filter((x) => x.inTimeline);
  const shown = [...(await timeline("withStacked=true")), ...(await Promise.all(partners.map((x) => timeline(`userId=${x.id}`)))).flat()];
  expect(p.timeline(me.uuid)).toEqual(shown.sort());
}

describe("three phones", () => {
  it.each((process.env.SEEDS ?? "1,2,3,4,5,6").split(",").map(Number))("agree with the server in the end (%i)", async (seed) => {
    const { w, people, found } = await play(seed, 90);
    for (const me of people) {
      const libraryId = await w.libraryOf(me.user);
      for (const p of me.phones) {
        expect(await p.sync()).toBe(true);
        await compare(me, p, found, libraryId);
        for (const id of p.trashedLocally) expect(me.erased.has(id)).toBe(true);
        // And with nothing new, there is nothing to send.
        await p.sync();
        expect(p.last).toEqual(["SyncCompleteV1"]);
      }
    }
  });

  it("take a library larger than a page in pieces", async () => {
    const w = await immichWorld();
    await w.connect();
    const server = await w.createServer("home");
    const token = await w.signIn(OWNER, server, "home");
    const first = await w.backUp("home", token);
    await w.copies(fromImmichId(first, "ast")!, 2600);
    const p = phone(w, "home", token);
    let done = false;
    let times = 0;
    for (; !done && times < 20; times++) done = await p.sync({ stopAfter: 4100 });
    expect([done, p.assets.size, p.exifs.size, times]).toEqual([true, 2600, 2600, 2]);
  });
});
