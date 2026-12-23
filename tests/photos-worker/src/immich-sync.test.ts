import { fromImmichId } from "@saas/contracts/immich-ids";
import { contextForTenant, indexScope } from "@saas/photos-db";
import { restoreGlobals } from "./hub-world";
import { phone } from "./immich-phone";
import { ANN, BEN, immichWorld, OWNER, uuidOf, type ImmichWorld } from "./immich-world";

// PXK-9: what sync sends, to whom, and where it goes on from.

afterEach(restoreGlobals);

const post = (body: unknown) => ({ method: "POST", body });
const put = (body: unknown) => ({ method: "PUT", body });
const del = (body?: unknown) => ({ method: "DELETE", ...(body === undefined ? {} : { body }) });
const ast = (id: string) => fromImmichId(id, "ast")!;

async function home() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const join = async (user: string) => {
    const token = await w.signIn(user, server, "home");
    const app = <T = Record<string, unknown>>(path: string, init?: Parameters<ImmichWorld["app"]>[3]) => w.app<T>("home", token, path, init);
    return { token, app, phone: phone(w, "home", token), add: (fields?: Record<string, string>) => w.backUp("home", token, fields) };
  };
  return { w, server, join, owner: await join(OWNER), ann: await join(ANN) };
}

describe("sync", () => {
  it("sends everything once, then only what is new, and nothing of anyone else's", async () => {
    const { owner, ann } = await home();
    const [a, b] = [await owner.add(), await owner.add()];
    const hers = await ann.add();
    expect(await owner.phone.sync()).toBe(true);
    expect([...owner.phone.assets.keys()].sort()).toEqual([a, b].sort());
    expect(owner.phone.exifs.size).toBe(2);
    expect(owner.phone.metadata.get("preferences")).toMatchObject({ tags: { enabled: true } });
    await ann.phone.sync();
    expect([...ann.phone.assets.keys()]).toEqual([hers]);
    const before = owner.phone.lines;
    await owner.phone.sync();
    expect(owner.phone.last).toEqual(["SyncCompleteV1"]);
    await owner.app(`/assets/${a}`, put({ isFavorite: true, description: "Trek" }));
    await owner.phone.sync();
    expect([owner.phone.assets.get(a)!.isFavorite, owner.phone.exifs.get(a)!.description]).toEqual([true, "Trek"]);
    expect(owner.phone.lines - before).toBeLessThan(8);
  });

  it("goes on from wherever it broke off", async () => {
    const { owner } = await home();
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await owner.add());
    await owner.app("/albums", post({ albumName: "Trek", assetIds: ids.slice(0, 3) }));
    let done = false;
    for (let i = 3; !done && i < 60; i += 3) done = await owner.phone.sync({ stopAfter: i, batch: 2 });
    expect(done).toBe(true);
    expect([...owner.phone.assets.keys()].sort()).toEqual(ids.sort());
    expect(owner.phone.albumAssets.size).toBe(3);
    expect(owner.phone.exifs.size).toBe(6);
  });

  it("tells a phone to trash its own copy only for a photo of its owner's that was deleted for good", async () => {
    const { w, owner, ann } = await home();
    const [erased, locked, kept] = [await owner.add(), await owner.add(), await owner.add()];
    await owner.app("/partners", post({ sharedWithId: uuidOf(ANN) }));
    await Promise.all([owner.phone.sync(), ann.phone.sync()]);
    expect(ann.phone.assets.size).toBe(3);
    await owner.app("/assets", del({ ids: [erased], force: true }));
    await w.native(OWNER, "/assets:update", { method: "POST", body: JSON.stringify({ assetIds: [ast(locked)], visibility: "locked" }) });
    await Promise.all([owner.phone.sync(), ann.phone.sync()]);
    for (const p of [owner.phone, ann.phone]) expect([...p.assets.keys()]).toEqual([kept]);
    expect([...owner.phone.trashedLocally]).toEqual([erased]);
    expect([...ann.phone.trashedLocally]).toEqual([]);
    // Into Immich's trash and out again, it stays the same photo.
    await owner.app("/assets", del({ ids: [kept] }));
    await owner.phone.sync();
    expect(owner.phone.assets.get(kept)!.deletedAt).not.toBeNull();
    await owner.app("/trash/restore", { method: "POST" });
    await owner.phone.sync();
    expect(owner.phone.assets.get(kept)!.deletedAt).toBeNull();
  });

  it("brings an album whole to someone let into it, and takes it away again", async () => {
    const { w, join, owner, ann } = await home();
    const [a, b] = [await owner.add(), await owner.add()];
    const ben = await join(BEN);
    const album = (await owner.app<{ id: string }>("/albums", post({ albumName: "Trek", assetIds: [a, b] }))).body.id;
    await Promise.all([owner.phone.sync(), ann.phone.sync(), ben.phone.sync()]);
    expect(ann.phone.albums.size).toBe(0);
    await owner.app(`/albums/${album}/users`, put({ albumUsers: [{ userId: uuidOf(ANN), role: "viewer" }, { userId: uuidOf(BEN), role: "editor" }] }));
    await Promise.all([owner.phone.sync(), ann.phone.sync(), ben.phone.sync()]);
    const people = [`${uuidOf(OWNER)} owner`, `${uuidOf(ANN)} viewer`, `${uuidOf(BEN)} editor`].sort();
    for (const p of [owner.phone, ann.phone, ben.phone]) expect([p.in(album), p.people(album)]).toEqual([[a, b].sort(), people]);
    // In the album, and not in her timeline.
    expect(ann.phone.timeline(uuidOf(ANN))).toEqual([]);
    expect(ann.phone.assets.get(a)).toMatchObject({ isFavorite: false, ownerId: uuidOf(OWNER) });

    await owner.app(`/albums/${album}/assets`, del({ ids: [a] }));
    await owner.app(`/albums/${album}/user/${uuidOf(ANN)}`, del());
    await owner.app(`/albums/${album}`, { method: "PATCH", body: { albumName: "Nepal" } });
    await Promise.all([owner.phone.sync(), ann.phone.sync(), ben.phone.sync()]);
    expect(ann.phone.albums.size + ann.phone.albumAssets.size + ann.phone.albumUsers.size).toBe(0);
    for (const p of [owner.phone, ben.phone]) expect([p.in(album), p.people(album), p.albums.get(album)!.name]).toEqual([[b], people.filter((x) => !x.startsWith(uuidOf(ANN))), "Nepal"]);
    // What happens in it now is not hers to hear.
    await owner.app(`/albums/${album}/assets`, put({ ids: [a] }));
    await ann.phone.sync();
    expect(ann.phone.last).toEqual(["SyncCompleteV1"]);
    expect(w.state.membershipDown).toBe(false);
  });

  it("shows a partner's photos, and those of a library two people share", async () => {
    const { w, owner, ann } = await home();
    const [his, hers] = [await owner.add(), await ann.add()];
    await ann.phone.sync();
    await owner.app("/partners", post({ sharedWithId: uuidOf(ANN) }));
    await ann.app(`/partners/${uuidOf(OWNER)}`, put({ inTimeline: true }));
    await ann.phone.sync();
    expect(ann.phone.timeline(uuidOf(ANN))).toEqual([his, hers].sort());
    await owner.app(`/partners/${uuidOf(ANN)}`, del());
    await ann.phone.sync();
    expect(ann.phone.timeline(uuidOf(ANN))).toEqual([hers]);

    // Ann lets the owner into her library: her photos are in the owner's timeline, still hers.
    await owner.phone.sync();
    await w.letIn(ANN, OWNER, "editor");
    await owner.phone.sync();
    expect(owner.phone.timeline(uuidOf(OWNER))).toEqual([his, hers].sort());
    expect(owner.phone.own(uuidOf(OWNER)).map((a) => a.id)).toEqual([his]);
    await w.native(ANN, `/libraries/${await w.libraryOf(ANN)}/members/${OWNER}`, { method: "DELETE" });
    await owner.phone.sync();
    // Not only out of the timeline: gone from the phone.
    expect([...owner.phone.assets.keys()]).toEqual([his]);
    expect([...owner.phone.trashedLocally]).toEqual([]);
  });

  it("what is in the trash of a library is not on the phone of someone who may only look at it", async () => {
    const { w, server, ann, owner } = await home();
    await w.letIn(OWNER, ANN, "viewer");
    const [his, other] = [await owner.add(), await owner.add()];
    const find = async (body: object) => (await ann.app<{ assets: { items: { id: string }[] } }>("/search/metadata", post(body))).body.assets.items.map((x) => x.id);
    // Her server shows his library to her too.
    await ann.phone.sync();
    expect([...ann.phone.assets.keys()].sort()).toEqual([his, other].sort());
    await owner.app("/assets", del({ ids: [his] }));
    for (const p of [ann.phone, phone(w, "home", await w.signIn(ANN, server, "home"))]) {
      await p.sync();
      expect([...p.assets.keys()]).toEqual([other]);
      expect([...p.trashedLocally]).toEqual([]);
    }
    expect([await find({ withDeleted: true }), await find({ trashedAfter: "2000-01-01T00:00:00.000Z" })]).toEqual([[other], []]);
    expect((await ann.app(`/assets/${his}`)).status).toBe(400);
    await owner.phone.sync();
    expect(owner.phone.assets.get(his)?.deletedAt).toBeTruthy();
    await owner.app("/trash/restore/assets", post({ ids: [his] }));
    await ann.phone.sync();
    expect([...ann.phone.assets.keys()].sort()).toEqual([his, other].sort());
    // An editor does see it: they may bring it back.
    await w.letIn(OWNER, ANN, "editor");
    await owner.app("/assets", del({ ids: [his] }));
    expect(await find({ withDeleted: true })).toHaveLength(2);
    await ann.phone.sync();
    expect(ann.phone.assets.get(his)?.deletedAt).toBeTruthy();
    // And not any more, once they may only look again.
    await w.letIn(OWNER, ANN, "viewer");
    await ann.phone.sync();
    expect([...ann.phone.assets.keys()]).toEqual([other]);
  });

  it("keeps the photos of someone who has left a shared library", async () => {
    const { w, server, owner, ann } = await home();
    const lib = await w.libraryOf(ANN);
    await w.letIn(ANN, OWNER, "editor");
    const [his, hers] = [await owner.add(), await ann.add()];
    // He added it to Ann's library, and then left.
    await indexScope(w.env as never, (await contextForTenant(w.env as never, w.tenantId, "test"))!).update("photos_asset", { id: ast(his) }, { library_id: lib });
    await w.native(ANN, `/libraries/${lib}/members/${OWNER}`, { method: "DELETE" });
    for (const p of [ann.phone, phone(w, "home", await w.signIn(ANN, server, "home"), { prunes: true })]) {
      await p.sync();
      expect(p.timeline(uuidOf(ANN))).toEqual([his, hers].sort());
    }
    // Who else has photos is not told to someone who is in none of their libraries.
    await owner.phone.sync();
    expect([...owner.phone.partners.keys()]).toEqual([]);
    expect(owner.phone.assets.has(hers)).toBe(false);
  });

  it("starts again when the server's libraries change, or the app or a person says so", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, OWNER, "editor");
    const [own, anns] = [await w.libraryOf(OWNER), await w.libraryOf(ANN)];
    const server = await w.createServer("home", { libraryIds: [own, anns] });
    const token = await w.signIn(OWNER, server, "home");
    const p = phone(w, "home", token);
    const id = await w.backUp("home", token);
    await p.sync();
    expect(p.assets.size).toBe(1);
    await w.platform(OWNER, `/${server.id}`, "PATCH", { libraryIds: [anns] });
    await p.sync();
    expect([p.resets, p.assets.size]).toEqual([1, 0]);
    await w.platform(OWNER, `/${server.id}`, "PATCH", { libraryIds: [own] });
    await p.sync();
    expect([p.resets, [...p.assets.keys()]]).toEqual([2, [id]]);
    // Its own wish, for one type: that is sent whole again, and the rest is not.
    p.exifs.clear();
    await w.app("home", token, "/sync/ack", del({ types: ["AssetExifV1"] }));
    await p.sync();
    expect([p.exifs.size, p.last]).toEqual([1, ["SyncAckV1", "AssetExifV1", "SyncAckV1", "SyncCompleteV1"]]);
    // From the sessions page.
    const [device] = (await w.app<{ id: string }[]>("home", token, "/sessions")).body;
    await w.app("home", token, `/sessions/${device!.id}`, put({ isPendingSyncReset: true }));
    await p.sync();
    expect([p.resets, p.assets.size]).toEqual([3, 1]);
    await p.sync();
    expect(p.resets).toBe(3);
  });

  it("keeps one device's place from another's, and a server's from another's", async () => {
    const { w, server, owner, ann } = await home();
    await owner.add();
    await owner.phone.sync();
    const second = phone(w, "home", await w.signIn(OWNER, server, "home"));
    await second.sync();
    expect(second.assets.size).toBe(1);
    expect((await ann.app<unknown[]>("/sync/ack")).body).toEqual([]);
    expect((await owner.app<unknown[]>("/sync/ack")).body.length).toBeGreaterThan(5);
    for (const acks of ["x", ["no"], [`At|999999999999999999|x`]]) expect((await owner.app("/sync/ack", post({ acks }))).status).toBe(400);
    // An ack from the future, as after a restore: start again rather than miss what is to come.
    await owner.app("/sync/ack", post({ acks: ["At|999999|AssetsV2"] }));
    await owner.phone.sync();
    expect([owner.phone.resets, owner.phone.assets.size]).toEqual([1, 1]);
    // Signed out, its place is gone too.
    await owner.app("/auth/logout", { method: "POST" });
    const left = await (w.env.DB_CONTROL as D1Database).prepare("SELECT count(DISTINCT session_id) AS n FROM immich_sync_ack").first<{ n: number }>();
    expect(left!.n).toBe(1);
  });

  it("shows stacks by their first, live photos by their still, and memories", async () => {
    const { w, owner } = await home();
    const [a, b, c] = [await owner.add(), await owner.add(), await owner.add()];
    await w.run();
    await owner.phone.sync();
    const stack = (await owner.app<{ id: string }>("/stacks", post({ assetIds: [b, a] }))).body.id;
    await owner.phone.sync();
    expect(owner.phone.timeline(uuidOf(OWNER))).toEqual([b, c].sort());
    await owner.app(`/stacks/${stack}`, put({ primaryAssetId: a }));
    await owner.phone.sync();
    expect(owner.phone.timeline(uuidOf(OWNER))).toEqual([a, c].sort());
    await owner.app(`/stacks/${stack}`, del());
    await owner.phone.sync();
    expect(owner.phone.timeline(uuidOf(OWNER))).toEqual([a, b, c].sort());

    const today = new Date();
    const back = `${today.getUTCFullYear() - 2}${today.toISOString().slice(4)}`;
    expect(owner.phone.memories.size).toBe(0);
    await owner.app("/assets", put({ ids: [a, b], dateTimeOriginal: back }));
    await owner.phone.sync();
    expect([...owner.phone.memories.values()]).toMatchObject([{ data: { year: today.getUTCFullYear() - 2 }, isSaved: false }]);
    const [memory] = [...owner.phone.memories.keys()];
    expect([...owner.phone.memoryAssets].sort()).toEqual([a, b].map((x) => `${memory} ${x}`).sort());
    await owner.app(`/memories/${memory}`, put({ isSaved: true }));
    await owner.app("/assets", del({ ids: [b] }));
    await owner.phone.sync();
    expect([owner.phone.memories.get(memory!)!.isSaved, [...owner.phone.memoryAssets]]).toEqual([true, [`${memory} ${a}`]]);
    await owner.app(`/memories/${memory}`, del());
    await owner.phone.sync();
    expect(owner.phone.memories.size + owner.phone.memoryAssets.size).toBe(0);
  });
});

