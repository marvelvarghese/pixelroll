import type { PhotoAlbum, PhotoAsset, PhotoChanges, PhotoPartners, SharedLink } from "@saas/contracts/photos";
import { sweepMembers } from "@photos-worker/member-ended";
import { route } from "@photos-worker/router";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { errorCode, ORG, OTHER_ORG, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

// What is left of a person's sharing once they are not in the workspace.

afterEach(restoreGlobals);

const [ANA, BEN, CY] = ["usr_owner", "usr_admin", "usr_viewer"] as const;
let shot = 0;
const photo = () => jpeg(exifSegment({ 0x0131: { ascii: `m${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

/** Ben shares with Ana and Cy, and they with him, in every way there is. */
async function world() {
  const w = await photosWorld();
  await w.connect();
  const on = async <T>(actor: string, method: string, path: string, body?: unknown) => w.json<T>(path, { method, actor, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const library = async (actor: string) => (await on<{ libraries: { id: string; role?: string }[] }>(actor, "GET", "/tenants/current")).libraries.map((l) => l.id);
  const [benLib] = await library(BEN);
  await library(CY);
  const upload = async (actor: string, lib: string) => ((await (await w.photos(`/libraries/${lib}/assets`, { method: "POST", body: photo() as never, headers: { "content-type": "image/jpeg" }, actor })).json()) as { data: { asset: { id: string } } }).data.asset.id;
  const [anas, bens] = [await upload(ANA, w.libraryId), await upload(BEN, benLib!)];
  await w.run();
  const link = await on<SharedLink>(BEN, "POST", "/shared-links", { assetIds: [bens] });
  const anasLink = await on<SharedLink>(ANA, "POST", "/shared-links", { assetIds: [anas] });
  for (const [a, b] of [[BEN, ANA], [CY, BEN], [ANA, CY]] as const) await on(a, "PUT", `/partners/${b}`);
  const album = await on<PhotoAlbum>(ANA, "POST", "/albums", { name: "Ana's", assetIds: [anas] });
  for (const p of [BEN, CY]) await on(ANA, "PUT", `/albums/${album.id}/members/${p}`, { role: "editor" });
  for (const p of [BEN, CY]) await on(ANA, "PUT", `/libraries/${w.libraryId}/members/${p}`, { role: "editor" });
  const bensAlbum = await on<PhotoAlbum>(BEN, "POST", "/albums", { name: "Ben's", assetIds: [bens] });
  await on(BEN, "PUT", `/albums/${bensAlbum.id}/members/${CY}`, { role: "editor" });
  await on(CY, "POST", `/albums/${bensAlbum.id}/activities`, { kind: "comment", text: "Nice" });
  await on(BEN, "PUT", `/libraries/${benLib}/members/${CY}`, { role: "viewer" });
  const sharing = async (usr: string) => ((await (await route(new Request(`https://p/v1/internal/organizations/${ORG}/members/${usr}/sharing`, { headers: { "x-internal-actor": "membership-worker" } }), w.env as never)).json()) as { data: unknown }).data;
  const visit = async (l: SharedLink) => (await route(new Request(`https://p/v1/public/photos/shares/${l.key}`), w.env as never)).status;
  const ended = (usr: string, headers: Record<string, string> = { "x-internal-actor": "membership-worker" }, org = ORG, method = "POST") => route(new Request(`https://p/v1/internal/organizations/${org}/members/${usr}:ended`, { method, headers }), w.env as never);
  const real = w.env.MEMBERSHIP_WORKER as Fetcher;
  /** Membership as it is once these people have left; or as it is when it is down. */
  const without = (...gone: string[]) => saying("removed", ...gone);
  /** The same, with what membership says of their place in the workspace; it gives them no role. */
  const saying = (member: string | undefined, ...gone: string[]) =>
    void (w.env.MEMBERSHIP_WORKER = {
      fetch: async (u: string, init?: RequestInit) => (gone.includes((JSON.parse(String(init?.body)) as { subject: { id: string } }).subject.id) ? Response.json({ data: { memberships: [], ...(member ? { member } : {}) } }) : real.fetch(u, init)),
    });
  const down = () => void (w.env.MEMBERSHIP_WORKER = { fetch: async () => new Response("{}", { status: 503 }) });
  const partners = async (who: string) => {
    const p = await on<PhotoPartners>(who, "GET", "/partners");
    return [p.sharedWith.map((x) => x.userId).sort(), p.sharedBy.map((x) => x.userId).sort()];
  };
  return { ...w, on, library, benLib: benLib!, anas, bens, link, anasLink, album, bensAlbum, sharing, visit, ended, without, saying, down, partners };
}

describe("a person who leaves the workspace", () => {
  it("is out of everything shared, both ways, and loses no photo; what others share stays", async () => {
    const w = await world();
    expect((await w.photos(`/assets/${w.bens}`)).status).toBe(200);
    expect([await w.visit(w.link), await w.visit(w.anasLink)]).toEqual([200, 200]);
    const since = (await w.json<PhotoChanges>("/changes?since=now")).cursor;
    // What the page says before.
    expect(await w.sharing(BEN)).toEqual({ links: 1, partners: 2, ownAlbums: 1, libraries: [{ id: w.benLib, name: expect.any(String), people: [CY] }] });
    w.without(BEN);
    const res = await w.ended(BEN);
    expect([res.status, ((await res.json()) as { data: unknown }).data]).toEqual([200, { links: 1, partners: 2, albums: 1, libraries: 1, ownAlbums: 1 }]);
    expect(await w.sharing(BEN)).toEqual({ links: 0, partners: 0, ownAlbums: 0, libraries: [{ id: w.benLib, name: expect.any(String), people: [CY] }] });
    // His album is his alone; his library is still open to who was in it.
    expect(await errorCode(await w.photos(`/albums/${w.bensAlbum.id}`, { actor: CY }))).toEqual([404, "not_found"]);
    expect((await w.photos(`/assets/${w.bens}`, { actor: CY })).status).toBe(200);

    // At once, though "still a member" is remembered for a minute.
    expect([await w.visit(w.link), await w.visit(w.anasLink)]).toEqual([404, 200]);
    expect(await w.partners(ANA)).toEqual([[CY], []]);
    expect(await w.partners(CY)).toEqual([[], [ANA]]);
    expect(await errorCode(await w.photos(`/assets/${w.bens}`))).toEqual([404, "asset_not_found"]);
    expect((await w.json<PhotoAlbum & { members: { userId: string }[] }>(`/albums/${w.album.id}`)).members.map((m) => m.userId)).not.toContain(BEN);
    expect((await w.photos(`/assets/${w.anas}`, { actor: CY })).status).toBe(200);
    // Ana's devices hear that he no longer shares with her.
    expect((await w.json<PhotoChanges>(`/changes?since=${since}`)).changes).toContainEqual(expect.objectContaining({ kind: "partner", op: "delete", sharerId: BEN, sharedWithId: ANA }));

    // Again does no harm; and back in the workspace he has his own, and nothing else.
    expect(((await (await w.ended(BEN)).json()) as { data: unknown }).data).toEqual({ links: 0, partners: 0, albums: 0, libraries: 0, ownAlbums: 0 });
    w.without();
    expect(await w.library(BEN)).toEqual([w.benLib]);
    expect((await w.on<PhotoAsset[]>(BEN, "POST", "/search", {})).map((a) => a.id)).toEqual([w.bens]);
    expect([await w.partners(BEN), await w.on(BEN, "GET", "/shared-links")]).toEqual([[[], []], []]);
    // His album is there with its photo and its comment, shared with nobody.
    expect(await w.on(BEN, "GET", "/albums")).toEqual([expect.objectContaining({ id: w.bensAlbum.id, shared: false, assetCount: 1 })]);
    expect(await w.on(BEN, "GET", `/albums/${w.bensAlbum.id}/activities`)).toHaveLength(1);
    expect(await errorCode(await w.photos(`/assets/${w.anas}`, { actor: BEN }))).toEqual([404, "asset_not_found"]);
    expect(await w.visit(w.link)).toBe(404);
  });

  it("whose photos are in someone else's library from before gets one of their own, not that one again", async () => {
    const w = await world();
    await w.on(BEN, "POST", "/assets:trash", { assetIds: [w.bens] });
    const db = w.env.DB_IDX_00 as D1Database;
    await db.prepare("UPDATE photos_asset SET library_id = ?, trashed_at = NULL WHERE id = ?").bind(w.libraryId, w.bens).run();
    await w.control.prepare("DELETE FROM photos_library_member WHERE user_id = ?").bind(BEN).run();
    await w.ended(BEN);
    expect(await w.library(BEN)).not.toContain(w.libraryId);
    expect(await w.library(BEN)).toHaveLength(1);
  });

  it("can only be reported by membership-worker", async () => {
    const w = await world();
    for (const h of [{}, { "x-internal-actor": "api-edge" }, { "x-actor-subject-id": ANA, "x-actor-subject-type": "user" }, { "x-internal-actor": "membership-worker", "x-actor-subject-id": ANA }] as Record<string, string>[]) {
      expect(await errorCode(await w.ended(BEN, h))).toEqual([404, "not_found"]);
      expect(await errorCode(await route(new Request(`https://p/v1/internal/organizations/${ORG}/members/${BEN}/sharing`, { headers: h }), w.env as never))).toEqual([404, "not_found"]);
    }
    expect((await w.ended(BEN, undefined, ORG, "GET")).status).toBe(405);
    expect((await w.ended("nobody")).status).toBe(404);
    // A workspace without photos, and another one that has them.
    expect((await w.ended(BEN, undefined, `org_${"0".repeat(32)}`)).status).toBe(200);
    await w.photos("/tenants", { method: "POST", org: OTHER_ORG });
    expect((await w.ended(BEN, undefined, OTHER_ORG)).status).toBe(200);
    expect(await w.visit(w.link)).toBe(200);
    expect(await w.partners(ANA)).toEqual([[CY], [BEN]]);
  });

  it("is not taken for one who left while they have no role, or when membership does not say", async () => {
    const w = await world();
    const before = await w.sharing(BEN);
    for (const member of ["active", undefined, "?"]) {
      w.saying(member, BEN);
      expect(await sweepMembers(w.env as never)).toBe(0);
    }
    w.without();
    expect(await w.sharing(BEN)).toEqual(before);
    expect([await w.visit(w.link), await w.partners(ANA), (await w.photos(`/assets/${w.anas}`, { actor: BEN })).status]).toEqual([200, [[CY], [BEN]], 200]);
    w.saying("never", BEN);
    expect(await sweepMembers(w.env as never)).toBe(1);
  });

  it("is found by the nightly check when only an album of theirs is shared", async () => {
    const w = await world();
    await w.ended(BEN);
    await w.on(BEN, "PUT", `/albums/${w.bensAlbum.id}/members/${CY}`, { role: "viewer" });
    w.without(BEN);
    expect(await sweepMembers(w.env as never)).toBe(1);
    expect((await w.photos(`/albums/${w.bensAlbum.id}`, { actor: CY })).status).toBe(404);
  });

  it("is found by the nightly check if the report was lost; no answer from membership ends nothing", async () => {
    const w = await world();
    w.down();
    expect(await sweepMembers(w.env as never)).toBe(0);
    w.without();
    expect(await sweepMembers(w.env as never)).toBe(0);
    expect(await w.partners(ANA)).toEqual([[CY], [BEN]]);
    w.without(BEN);
    expect(await sweepMembers(w.env as never)).toBe(1);
    expect(await w.partners(ANA)).toEqual([[CY], []]);
    w.without();
    expect(await w.visit(w.link)).toBe(404);
    expect(await w.visit(w.anasLink)).toBe(200);
  });
});
