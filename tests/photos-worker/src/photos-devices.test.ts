import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhotoChange, PhotoChanges } from "@saas/contracts/photos";
import { PhotoMirror, PixelRoll } from "@saas/sdk";
import { handlePhotosRoute } from "@api-edge/photos-facade";
import { runCli } from "@cli/cli-runner";
import { route } from "@photos-worker/router";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { errorCode, ORG, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

afterEach(restoreGlobals);

// Several devices at once on the native API (PXA-14): browser windows, which
// keep a `PhotoMirror`, and the real CLI. Requests go through api-edge as they
// do in the world, except in the long random run, which would meet its limits.

const [ANA, BEN, CY] = ["usr_owner", "usr_admin", "usr_viewer"] as const;
let shot = 0;
const photo = (day = 1) => jpeg(exifSegment({ 0x0131: { ascii: `n${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: `2023:05:${String(day).padStart(2, "0")} 10:00:00` }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

async function world(throughEdge = true) {
  const w = await photosWorld();
  await w.connect();
  const photosWorker = { fetch: (u: string, init?: RequestInit) => route(new Request(u, { ...init, ...(init?.body ? { duplex: "half" } : {}) } as RequestInit), w.env as never) };
  const identity = { fetch: async (_u: string, init?: RequestInit) => Response.json({ data: { actor: { actorType: "user", actorId: new Headers(init?.headers).get("authorization")!.replace("Bearer sps_ses_", ""), email: "someone@example.com" } } }) };
  const edge = { ENVIRONMENT: "test", PHOTOS_WORKER: photosWorker, IDENTITY_WORKER: identity };
  /** `fetch`, for one person's session. */
  const fetchAs = (who: string) => (async (url: string, init: RequestInit) => {
    const r = new Request(url, { ...init, ...(init.body ? { duplex: "half" } : {}) } as RequestInit);
    if (throughEdge) return handlePhotosRoute(r, edge as never, "req_1", new URL(url).pathname);
    r.headers.set("x-actor-subject-id", who);
    return route(r, w.env as never);
  }) as unknown as typeof fetch;
  const sdk = (who: string) => new PixelRoll({ baseUrl: "https://api.test", auth: { kind: "bearer", token: `sps_ses_${who}` }, fetch: fetchAs(who) });
  const browser = (who: string) => {
    const pr = sdk(who);
    return Object.assign(new PhotoMirror(pr, ORG, who), { pr });
  };
  const feed = (who: string, query: string) => w.json<PhotoChanges>(`/changes?${query}`, { actor: who });
  return { ...w, sdk, browser, feed };
}
type World = Awaited<ReturnType<typeof world>>;
type Mirror = ReturnType<World["browser"]>;

/** All a mirror holds, in an order of its own. */
function held(m: PhotoMirror) {
  const sorted = <V>(entries: Iterable<[string, V]>) => [...entries].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    assets: sorted(m.assets), albums: sorted(m.albums), albumAssets: sorted([...m.albums.keys()].map((id): [string, string[]] => [id, m.photosIn(id).map((a) => a.id)])),
    tags: sorted(m.tags), libraries: [...m.libraries].sort(), partners: [...m.partners].sort(),
  };
}
async function same(w: World, who: string, ...mirrors: Mirror[]) {
  const truth = w.browser(who);
  await truth.sync();
  for (const m of mirrors) {
    await m.sync();
    expect(held(m)).toEqual(held(truth));
  }
}

describe("several devices", () => {
  // The edge says how long each request took.
  const { log } = console;
  beforeEach(() => void (console.log = () => undefined));
  afterEach(() => void (console.log = log));

  it("two browser windows and the CLI stay the same through edits, deletes and album changes", async () => {
    const w = await world();
    const dir = await mkdtemp(join(tmpdir(), "pixelroll-"));
    const cli = async (...argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const { exitCode } = await runCli([...argv, "--output=json"], {
        configDir: dir, stdout: (l) => out.push(l), stderr: (l) => err.push(l), sdkFactory: () => w.sdk(ANA),
        tokenStore: { kind: "memory", load: async () => ({ apiUrl: "https://api.test", token: "t" }), save: async () => undefined, clear: async () => undefined } as never,
      });
      if (exitCode !== 0) throw new Error(`${argv.join(" ")}: ${exitCode} ${err.join()}`);
      return out;
    };
    try {
      await writeFile(join(dir, "config.json"), JSON.stringify({ activeOrgId: ORG }));
      const [one, two] = [w.browser(ANA), w.browser(ANA)];
      await one.sync();
      await cli("photos", "changes", "--device=laptop");

      // The CLI uploads; both windows see it, and what the pipeline makes of it.
      await writeFile(join(dir, "a.jpg"), photo(1));
      await writeFile(join(dir, "b.jpg"), photo(2));
      const uploaded = JSON.parse((await cli("photos", "upload", join(dir, "a.jpg"), join(dir, "b.jpg"))).join("")) as { id: string }[];
      const [a, b] = uploaded.map((u) => u.id) as [string, string];
      expect((await one.sync()).map((c) => c.kind === "asset" && c.id)).toEqual([a, b]);
      expect(one.assets.get(a)!.thumbnail).toBe("pending");
      await w.run();
      await same(w, ANA, one, two);
      expect(one.assets.get(a)).toMatchObject({ thumbnail: "ready", takenAt: "2023-05-01T10:00:00.000Z", originalName: "a.jpg" });

      // One window edits and makes an album; the other, and the CLI, hear of it.
      await one.pr.photoLibrary.update(ORG, [a], { favourite: true, title: "Us" });
      const album = await one.pr.albums.create(ORG, { name: "Trip", assetIds: [a] });
      await same(w, ANA, one, two);
      expect(two.assets.get(a)!.favourite).toBe(true);
      expect(two.photosIn(album.id).map((x) => x.id)).toEqual([a]);
      const heard = (await cli("photos", "changes", "--device=laptop")).map((l) => JSON.parse(l) as PhotoChange);
      expect(heard.filter((c) => c.kind === "asset").map((c) => c.id).sort()).toEqual([a, b].sort());
      expect(heard).toContainEqual(expect.objectContaining({ kind: "album", op: "upsert", id: album.id }));
      expect(await cli("photos", "changes", "--device=laptop")).toEqual([]);

      // The CLI adds to the album and trashes; the second window deletes for good.
      await cli("albums", "add", album.id, b);
      await cli("photos", "trash", a);
      await same(w, ANA, one, two);
      expect(one.assets.get(a)!.trashedAt).not.toBeNull();
      expect(two.albums.get(album.id)!.assetCount).toBe(1);
      await two.pr.photoLibrary.deleteForever(ORG, [a]);
      await same(w, ANA, one, two);
      expect([...one.assets.keys()]).toEqual([b]);
      expect((await cli("photos", "changes", "--device=laptop")).map((l) => JSON.parse(l) as PhotoChange)).toContainEqual(expect.objectContaining({ kind: "asset", op: "delete", id: a }));

      await cli("albums", "remove", album.id, b);
      await same(w, ANA, one, two);
      await one.pr.albums.remove(ORG, album.id);
      await same(w, ANA, one, two);
      expect(two.albums.size).toBe(0);
      expect(two.assets.has(b)).toBe(true);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("gives and takes away what is shared: an album, a partner's photos, a library", async () => {
    const w = await world();
    const [x, y, z] = [await w.add(photo(1), "image/jpeg"), await w.add(photo(2), "image/jpeg"), await w.add(photo(3), "image/jpeg")];
    await w.run();
    const ana = w.sdk(ANA);
    const ben = w.browser(BEN);
    await ben.sync();
    expect(ben.assets.size).toBe(0);
    const album = await ana.albums.create(ORG, { name: "Trip", assetIds: [x, y] });
    await ben.sync();
    expect(ben.albums.size).toBe(0);
    await ana.albums.setMember(ORG, album.id, BEN, "viewer");
    await same(w, BEN, ben);
    expect([...ben.assets.keys()].sort()).toEqual([x, y].sort());
    // Locked and trashed while he looks; brought back.
    await ana.photoLibrary.update(ORG, [x], { visibility: "locked" });
    await ana.photoLibrary.trash(ORG, [y]);
    await same(w, BEN, ben);
    expect(ben.assets.size).toBe(0);
    await ana.photoLibrary.restore(ORG, [y]);
    await same(w, BEN, ben);
    expect([...ben.assets.keys()]).toEqual([y]);
    await ana.photoLibrary.trash(ORG, [y]);
    await ana.photoLibrary.deleteForever(ORG, [y]);
    await same(w, BEN, ben);
    expect(ben.photosIn(album.id)).toEqual([]);
    await ana.photoLibrary.update(ORG, [x], { visibility: "timeline" });
    await ana.albums.removeMember(ORG, album.id, BEN);
    await same(w, BEN, ben);
    expect([ben.assets.size, ben.albums.size]).toEqual([0, 0]);

    await ana.partners.add(ORG, BEN);
    await same(w, BEN, ben);
    expect([...ben.assets.keys()].sort()).toEqual([x, z].sort());
    await ana.photoLibrary.update(ORG, [z], { visibility: "archive" });
    await same(w, BEN, ben);
    expect([...ben.assets.keys()]).toEqual([x]);
    await ana.partners.remove(ORG, BEN);
    await same(w, BEN, ben);
    expect(ben.assets.size).toBe(0);

    await ana.photos.setLibraryMember(ORG, w.libraryId, BEN, "editor");
    await same(w, BEN, ben);
    // The trash is for those who may change the library: it goes, and comes, with that.
    await ana.photoLibrary.trash(ORG, [x]);
    for (const role of ["viewer", "editor"] as const) {
      await ana.photos.setLibraryMember(ORG, w.libraryId, BEN, role);
      await same(w, BEN, ben);
      expect(ben.assets.has(x)).toBe(role === "editor");
    }
    await ana.photoLibrary.restore(ORG, [x]);
    await same(w, BEN, ben);
    expect([...ben.assets.keys()].sort()).toEqual([x, z].sort());
    await ana.photos.removeLibraryMember(ORG, w.libraryId, BEN);
    await same(w, BEN, ben);
    expect(ben.assets.size).toBe(0);
  });

  it("tells a person nothing of what is not theirs, not even that it happened", async () => {
    const w = await world();
    const start = (await w.feed(CY, "since=now")).cursor;
    const a = await w.add(photo(), "image/jpeg");
    const b = await w.add(photo(), "image/jpeg");
    await w.run();
    const ana = w.sdk(ANA);
    await ana.photoLibrary.assignTags(ORG, [(await ana.photoLibrary.createTag(ORG, { name: "Secret" })).id], [a]);
    await ana.photoLibrary.createStack(ORG, [a, b]);
    await ana.photoLibrary.updateMemory(ORG, "2023-05-01", { saved: true });
    const album = await ana.albums.create(ORG, { name: "Trip", assetIds: [a] });
    await ana.albums.setMember(ORG, album.id, BEN, "viewer");
    await ana.albums.comment(ORG, album.id, "psst");
    await ana.sharedLinks.create(ORG, { albumId: album.id });
    await ana.partners.add(ORG, BEN);
    await ana.photoLibrary.trash(ORG, [a]);
    await ana.photoLibrary.deleteForever(ORG, [a]);
    await ana.albums.removeMember(ORG, album.id, BEN);
    await ana.albums.remove(ORG, album.id);
    expect((await w.feed(CY, `since=${start}`)).changes).toEqual([]);
    const kinds = new Set((await w.feed(ANA, `since=${start}`)).changes.map((c) => c.kind));
    expect([...kinds].sort()).toEqual(["album", "asset", "memory", "partner", "shared_link", "stack", "tag"]);
    // Ben hears of the album and the photos he had, and of nothing Ana keeps to herself. The link's key is in no change.
    const bens = await w.feed(BEN, `since=${start}`);
    expect(new Set(bens.changes.map((c) => c.kind))).toEqual(new Set(["asset", "album", "partner"]));
    expect(JSON.stringify(await w.feed(ANA, `since=${start}`))).not.toMatch(/"key"|key_hash|password_hash/);
  });

  it("remembers where each device is, never goes back, and starts a new or a lost one again", async () => {
    const w = await world();
    const ack = (device: unknown, cursor: unknown, actor = ANA) => w.post<{ cursor: string }>("/changes:ack", { device, cursor }, actor);
    expect(await w.feed(ANA, "device=phone")).toMatchObject({ changes: [], reset: true });
    const { cursor } = await w.feed(ANA, "since=now");
    await ack("phone", cursor);
    const a = await w.add(photo(), "image/jpeg");
    const first = await w.feed(ANA, "device=phone&limit=1");
    expect(first).toMatchObject({ more: true, reset: false, changes: [{ kind: "asset", id: a }] });
    // Not acknowledged, so the same again.
    expect(await w.feed(ANA, "device=phone&limit=1")).toEqual(first);
    const end = (await w.feed(ANA, "since=now")).cursor;
    await ack("phone", end);
    expect((await ack("phone", cursor)).cursor).toBe(end);
    expect((await w.feed(ANA, "device=phone")).changes).toEqual([]);
    // Another device, and another person with a device of the same name, have places of their own.
    expect((await w.feed(ANA, "device=tablet")).reset).toBe(true);
    expect((await w.feed(BEN, "device=phone")).reset).toBe(true);
    // The Immich gateway's own streams on that device are not touched.
    await w.json("/cursors", { method: "PUT", body: JSON.stringify({ device: "phone", cursors: { AssetV1: 1 } }) });
    expect(await w.json("/cursors?device=phone")).toEqual({ native: Number(end), AssetV1: 1 });
    // A place past the end of the log means the log was put back: start again.
    expect((await w.feed(ANA, "since=999999999")).reset).toBe(true);
    for (const q of ["", "since=abc", "since=-1", "device=a%20b", "since=1&limit=0", "since=1&limit=1001"]) expect(await errorCode(await w.photos(`/changes?${q}`))).toEqual([400, "validation_failed"]);
    for (const [d, c] of [["phone", "999999999"], ["", "1"], ["phone", 1], ["phone", undefined]]) expect(await errorCode(await w.photos("/changes:ack", { method: "POST", body: JSON.stringify({ device: d, cursor: c }) }))).toEqual([400, "validation_failed"]);
    expect((await errorCode(await w.photos("/changes?since=0", { org: "org_00000000000000000000000000000099" })))[0]).toBeGreaterThanOrEqual(400);
  });

  it.each(Array.from({ length: Number(process.env.SEEDS ?? 3) }, (_, i) => i + 1))("comes out the same after a long random day (%i)", async (seed) => {
    const w = await world(false);
    let state = seed * 2654435761;
    const random = (n: number) => {
      state = (Math.imul(state ^ (state >>> 15), 1597334677) + 0x9e3779b9) >>> 0;
      return ((state ^ (state >>> 13)) >>> 0) % n;
    };
    const pick = <T>(from: T[]): T | undefined => from[random(from.length || 1)];
    const people = [ANA, BEN, CY];
    const sdk = Object.fromEntries(people.map((p) => [p, w.sdk(p)])) as Record<string, PixelRoll>;
    const devices = people.flatMap((p) => [w.browser(p), w.browser(p)].map((m) => ({ p, m })));
    for (const p of people) await sdk[p]!.photos.current(ORG);
    const photos: string[] = [];
    const albums: { id: string; owner: string }[] = [];
    const upload = async (p: string) => {
      const lib = (await sdk[p]!.photos.current(ORG)).libraries[0]!.id;
      photos.push((await sdk[p]!.photos.upload(ORG, lib, new Blob([photo(1 + random(28)) as never], { type: "image/jpeg" }))).asset.id);
    };
    for (let i = 0; i < 6; i++) await upload(people[i % 3]!);
    const acts: ((p: string, ids: string[]) => Promise<unknown>)[] = [
      (p) => upload(p),
      (p, ids) => sdk[p]!.photoLibrary.update(ORG, ids, { favourite: random(2) === 0 }),
      (p, ids) => sdk[p]!.photoLibrary.update(ORG, ids, { visibility: (["timeline", "archive", "locked"] as const)[random(3)]! }),
      (p, ids) => sdk[p]!.photoLibrary.trash(ORG, ids),
      (p, ids) => sdk[p]!.photoLibrary.restore(ORG, ids),
      (p, ids) => sdk[p]!.photoLibrary.deleteForever(ORG, ids),
      (p, ids) => sdk[p]!.photoLibrary.createStack(ORG, ids),
      (p, ids) => sdk[p]!.photoLibrary.unstack(ORG, ids),
      async (p, ids) => albums.push({ id: (await sdk[p]!.albums.create(ORG, { name: `A${albums.length}`, assetIds: ids })).id, owner: p }),
      (p, ids) => sdk[p]!.albums.addAssets(ORG, pick(albums)?.id ?? "alb_x", ids),
      (p, ids) => sdk[p]!.albums.removeAssets(ORG, pick(albums)?.id ?? "alb_x", ids),
      () => { const a = pick(albums); return a ? sdk[a.owner]!.albums.setMember(ORG, a.id, pick(people)!, random(2) ? "editor" : "viewer") : Promise.resolve(); },
      () => { const a = pick(albums); return a ? sdk[a.owner]!.albums.removeMember(ORG, a.id, pick(people)!) : Promise.resolve(); },
      () => { const a = random(4) === 0 ? pick(albums) : undefined; return a ? sdk[a.owner]!.albums.remove(ORG, a.id) : Promise.resolve(); },
      (p) => sdk[p]!.partners.add(ORG, pick(people)!),
      (p) => sdk[p]!.partners.remove(ORG, pick(people)!),
      async (p) => { const { libraries } = await sdk[p]!.photos.current(ORG); return sdk[p]!.photos.setLibraryMember(ORG, libraries[0]!.id, pick(people)!, random(2) ? "editor" : "viewer"); },
      async (p) => { const { libraries } = await sdk[p]!.photos.current(ORG); return sdk[p]!.photos.removeLibraryMember(ORG, libraries[0]!.id, pick(people)!); },
      (p) => sdk[p]!.photoLibrary.createTag(ORG, { name: `T${random(5)}` }),
      (_p) => w.run(),
    ];
    let refused = 0;
    for (let i = 0; i < 160; i++) {
      const ids = [...new Set([pick(photos)!, pick(photos)!, pick(photos)!])];
      // Many of these are not allowed, as in life; a refusal must change nothing.
      await acts[random(acts.length)]!(pick(people)!, ids).catch((e: { status?: number }) => {
        if (!e.status || e.status >= 500) throw e;
        refused++;
      });
      if (random(3) === 0) await pick(devices)!.m.sync();
    }
    expect(refused).toBeLessThan(120);
    for (const p of people) await same(w, p, ...devices.filter((d) => d.p === p).map((d) => d.m));
  });
});
