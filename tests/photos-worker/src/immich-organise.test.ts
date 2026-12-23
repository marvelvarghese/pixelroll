import { restoreGlobals } from "./hub-world";
import { ANN, BEN, immichWorld, OWNER, uuidOf, type ImmichWorld } from "./immich-world";

// PXK-6: tags, stacks and memories through the Immich API. Immich's own suite
// checks the shapes of tags and stacks; here is who may do what, and memories.

afterEach(restoreGlobals);

type Msg = { message: string };
type Tag = { id: string; name: string; value: string; parentId?: string };
type Stack = { id: string; primaryAssetId: string; assets: { id: string }[] };
type Memory = { id: string; isSaved: boolean; seenAt?: string; memoryAt: string; data: { year: number }; assets: { id: string }[] };
const post = (body: unknown) => ({ method: "POST", body });
const put = (body: unknown) => ({ method: "PUT", body });
const patch = (body: unknown) => ({ method: "PATCH", body });
const del = (body?: unknown) => ({ method: "DELETE", ...(body === undefined ? {} : { body }) });

async function home() {
  const w = await immichWorld();
  await w.connect();
  const server = await w.createServer("home");
  const tokens = { owner: await w.signIn(OWNER, server, "home"), ann: await w.signIn(ANN, server, "home"), ben: await w.signIn(BEN, server, "home") };
  const as = (token: string | null) => <T = Record<string, unknown>>(path: string, init?: Parameters<ImmichWorld["app"]>[3]) => w.app<T>("home", token, path, init);
  return { w, owner: as(tokens.owner), ann: as(tokens.ann), nobody: as(null), tokens };
}

describe("tags", () => {
  it("are one person's, on their own photos", async () => {
    const { w, owner, ann, tokens } = await home();
    const [mine, hers] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.ann)];
    const [nepal] = (await owner<Tag[]>("/tags", put({ tags: ["Places/Nepal"] }))).body;
    expect((await owner<Tag[]>("/tags")).body.map((t) => t.value)).toEqual(["Places", "Places/Nepal"]);
    expect(nepal!.parentId).toBeDefined();
    expect((await ann<Tag[]>("/tags")).body).toEqual([]);
    for (const [path, init] of [[`/tags/${nepal!.id}`, {}], [`/tags/${nepal!.id}`, patch({ name: "x" })], [`/tags/${nepal!.id}`, del()], [`/tags/${nepal!.id}/assets`, put({ ids: [hers] })], [`/tags/${nepal!.id}/assets`, del({ ids: [mine] })]] as const) {
      const r = await ann<Msg>(path, init);
      expect([r.status, r.body.message]).toEqual([400, expect.stringMatching(/^Not found or no tag\.\w+ access$/)]);
    }
    expect((await ann<Msg>("/tags", post({ name: "x", parentId: nepal!.id }))).body.message).toBe("Not found or no tag.read access");
    expect((await owner(`/tags/${nepal!.id}/assets`, put({ ids: [mine, hers] }))).body).toEqual([{ id: mine, success: true }, { id: hers, success: false, error: "no_permission" }]);
    expect((await owner(`/tags/${nepal!.id}/assets`, put({ ids: [mine] }))).body).toEqual([{ id: mine, success: false, error: "duplicate" }]);
    expect((await owner("/tags/assets", put({ tagIds: [nepal!.id], assetIds: [mine] }))).body).toEqual({ count: 0 });
    expect((await owner("/tags/assets/search", post({ assetIds: [mine] }))).body).toEqual([{ tagId: nepal!.id, assetIds: [mine] }]);
    expect((await owner("/tags/assets/search", post({ assetIds: [mine, hers] }))).status).toBe(400);
    expect((await owner<{ tags: Tag[] }>(`/assets/${mine}`)).body.tags.map((t) => t.value)).toEqual(["Places/Nepal"]);

    // Someone who sees the photo in an album does not see its owner's tags.
    await owner("/albums", post({ albumName: "a", assetIds: [mine], albumUsers: [{ userId: uuidOf(ANN), role: "editor" }] }));
    expect((await ann(`/assets/${mine}`)).body).toMatchObject({ tags: [], stack: null });
  });
});

describe("stacks", () => {
  it("are made of one's own photos, and only their maker undoes them", async () => {
    const { w, owner, ann, tokens } = await home();
    const [a, b, c] = [await w.backUp("home", tokens.owner), await w.backUp("home", tokens.owner), await w.backUp("home", tokens.owner)];
    const hers = await w.backUp("home", tokens.ann);
    expect((await owner<Msg>("/stacks", post({ assetIds: [a, hers] }))).body.message).toBe("Not found or no asset.update access");
    const stack = (await owner<Stack>("/stacks", post({ assetIds: [a, b, c] }))).body;
    for (const [path, init] of [[`/stacks/${stack.id}`, {}], [`/stacks/${stack.id}`, patch({ primaryAssetId: b })], [`/stacks/${stack.id}`, del()], ["/stacks", del({ ids: [stack.id] })], [`/stacks/${stack.id}/assets/${b}`, del()]] as const) expect((await ann<Msg>(path, init)).body.message).toMatch(/^Not found or no stack\.\w+ access$/);
    expect((await owner<Msg>(`/stacks/${stack.id}`, patch({ primaryAssetId: hers }))).body.message).toBe("Primary asset must be in the stack");
    expect((await owner<Stack>(`/stacks/${stack.id}`, patch({ primaryAssetId: b }))).body.primaryAssetId).toBe(b);
    expect((await owner<Msg>(`/stacks/${stack.id}/assets/${b}`, del())).body.message).toBe("Cannot remove stack's primary asset");
    expect((await owner(`/stacks/${stack.id}/assets/${c}`, del())).status).toBe(204);
    expect((await owner<Stack[]>("/stacks")).body.map((k) => k.assets.map((x) => x.id))).toEqual([[b, a]]);
    expect((await owner("/stacks", del({ ids: [stack.id] }))).status).toBe(204);
    // The photos stay.
    for (const id of [a, b, c]) expect((await owner(`/assets/${id}`)).body).toMatchObject({ stack: null, isTrashed: false });
  });

  it("over two servers' libraries shows each server only its own part", async () => {
    const w = await immichWorld();
    await w.connect();
    await w.letIn(ANN, OWNER, "editor");
    const family = await w.createServer("family", { libraryIds: [await w.libraryOf(OWNER)] });
    const club = await w.createServer("club", { libraryIds: [await w.libraryOf(ANN)] });
    const [f, c] = [await w.signIn(OWNER, family, "family"), await w.signIn(OWNER, club, "club")];
    const at = { fileCreatedAt: "2023-05-01T10:00:00.000Z" };
    const [first, x, y] = [await w.backUp("family", f, at), await w.backUp("club", c, at), await w.backUp("club", c, at)];
    await w.run();
    const ast = async (id: string) => (await import("@saas/contracts/immich-ids")).fromImmichId(id, "ast")!;
    await w.native(OWNER, "/stacks", { method: "POST", body: JSON.stringify({ assetIds: [await ast(first), await ast(x), await ast(y)] }) });
    // One photo of it here: no stack at all.
    expect((await w.app<unknown[]>("family", f, "/stacks")).body).toEqual([]);
    expect((await w.app("family", f, `/assets/${first}`)).body).toMatchObject({ stack: null });
    const there = (await w.app<Stack[]>("club", c, "/stacks")).body;
    expect(there).toHaveLength(1);
    expect(there[0]!.assets.map((a) => a.id).sort()).toEqual([x, y].sort());
    expect([x, y]).toContain(there[0]!.primaryAssetId);
    expect(JSON.stringify((await w.app("club", c, `/assets/${x}`)).body)).not.toContain(first);
    // And shown as one, it is still shown (the memories do that).
    const days = (await w.app<Memory[]>("club", c, "/memories?for=2026-05-01")).body;
    expect(days.flatMap((m) => m.assets.map((a) => a.id))).toEqual([[x, y].sort()[0]]);
  });
});

describe("memories", () => {
  it("are of this day in other years, kept, seen or put away for one person", async () => {
    const { w, owner, ann, tokens } = await home();
    const photo = await w.backUp("home", tokens.owner);
    await w.run();
    const day = (await owner<Memory[]>("/memories?for=2026-05-01T00:00:00.000Z")).body;
    expect(day).toMatchObject([{ type: "on_this_day", data: { year: 2023 }, isSaved: false, memoryAt: "2023-05-01T00:00:00.000Z", assets: [{ id: photo }] }]);
    const id = day[0]!.id;
    expect((await ann<Memory[]>("/memories?for=2026-05-01")).body).toEqual([]);
    expect((await ann<Msg>(`/memories/${id}`)).body.message).toBe("Not found or no memory.read access");
    expect((await ann<Msg>(`/memories/${id}`, patch({ isSaved: true }))).body.message).toBe("Not found or no memory.update access");
    expect((await owner<Memory>(`/memories/${id}`, patch({ isSaved: true, seenAt: "2026-05-01T08:00:00.000Z" }))).body).toMatchObject({ isSaved: true, seenAt: expect.any(String) });
    expect((await owner<Memory[]>("/memories?isSaved=true")).body.map((m) => m.id)).toEqual([id]);
    expect((await owner("/memories/statistics?for=2026-05-01")).body).toEqual({ total: 1 });
    expect((await owner(`/memories/${id}/assets`, put({ ids: [photo] }))).status).toBe(400);
    expect((await owner(`/memories/${id}`, del())).status).toBe(204);
    expect((await owner<Memory[]>("/memories?for=2026-05-01")).body).toEqual([]);
    expect((await owner(`/memories/${id}`)).status).toBe(400);
    expect((await owner(`/assets/${photo}`)).body).toMatchObject({ isTrashed: false });
    for (const bad of ["x", "6d656d6f-7279-4000-8000-000020230231", photo]) expect((await owner(`/memories/${bad}`)).status).toBe(400);
    expect((await owner("/memories?for=2023-02-31")).status).toBe(400);
  });
});
