import type { PhotoAlbum, PhotoAsset, PhotoCleanup, PhotoTrip, PhotoTripDetail, SharedLink } from "@saas/contracts/photos";
import { exifSegment, jpeg, sof } from "../../media/src/build";
import { errorCode, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

afterEach(restoreGlobals);

const [ANA, BEN] = ["usr_owner", "usr_admin"] as const;
const DAY = 86_400_000;
let shot = 0;
const photo = () => jpeg(exifSegment({ 0x0131: { ascii: `n${++shot}` } }), sof(4000, 3000));

async function world() {
  const w = await photosWorld();
  await w.connect();
  const db = w.env.DB_IDX_00 as D1Database;
  const control = w.env.DB_CONTROL as D1Database;
  const set = (id: string, values: Record<string, string | number | null>) =>
    db.prepare(`UPDATE photos_asset SET ${Object.keys(values).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...Object.values(values), id).run();
  /** One that a test says everything of. */
  const make = async (values: Record<string, string | number | null> = {}, bytes = photo()) => {
    const id = await w.add(bytes, "image/jpeg");
    await set(id, { taken_at: Date.now() - 60 * DAY, ...values });
    return id;
  };
  const screenshot = (name = "Screenshot_20260101-120000.png", values: Record<string, string | number | null> = {}) => make({ original_name: name, mime: "image/png", width: 1080, height: 2400, ...values });
  const cleanup = (actor?: string) => w.json<PhotoCleanup>("/cleanup", actor ? { actor } : {});
  const shots = async (actor?: string) => (await cleanup(actor)).screenshots.map((a) => a.id).sort();
  const row = async <T>(sql: string) => (await db.prepare(sql).all<T>()).results;
  return { ...w, db, control, set, make, screenshot, cleanup, shots, row };
}

describe("cleaning up", () => {
  it("offers screenshots older than 30 days, and none that somebody cares for", async () => {
    const w = await world();
    const old = [await w.screenshot(), await w.screenshot("Bildschirmfoto 2026-01-01 um 12.00.00.png"), await w.screenshot("IMG_4711.PNG", { width: 1179, height: 2556 }), await w.screenshot("IMG_4712.PNG", { width: 2556, height: 1179 })];
    await w.make({ original_name: "beach.jpg" });
    // Saved from a page, so PNG and without a camera too, but as large as no screen.
    await w.screenshot("IMG_4713.PNG", { width: 1179, height: 2000 });
    await w.screenshot("my screenshot of Screenshot.png");
    await w.screenshot("Screenshot_of_a_camera.jpg", { exif: JSON.stringify({ make: "Canon" }) });
    await w.screenshot("Screenshot_new.png", { taken_at: Date.now() - 29 * DAY });
    await w.screenshot("Screenshot_heart.png", { favourite: 1 });
    await w.screenshot("Screenshot_archived.png", { visibility: "archive" });
    await w.screenshot("Screenshot_locked.png", { visibility: "locked" });
    await w.screenshot("Screenshot_trash.png", { trashed_at: Date.now() });
    const placed = await w.screenshot("Screenshot_album.png");
    const album = await w.post<PhotoAlbum>("/albums", { name: "Receipts" });
    await w.post(`/albums/${album.id}/assets`, { assetIds: [placed] });
    const linked = await w.screenshot("Screenshot_link.png");
    await w.post<SharedLink>("/shared-links", { assetIds: [linked] });

    expect(await w.shots()).toEqual([...old].sort());
    const all = await w.cleanup();
    expect(all).toMatchObject({ copies: [], count: 4 });
    expect(all.screenshots[0]).toMatchObject({ mime: "image/png", visibility: "timeline" });
    // Another person's photos are never theirs to clean up.
    expect(await w.shots(BEN)).toEqual([]);

    expect(await w.post("/cleanup:keep", { assetIds: old.slice(0, 2), keep: true })).toEqual({ changed: expect.arrayContaining(old.slice(0, 2)), refused: [] });
    await w.post("/cleanup:keep", { assetIds: old.slice(0, 1), keep: true });
    expect(await w.shots()).toEqual(old.slice(2).sort());
    await w.post("/cleanup:keep", { assetIds: old.slice(0, 1), keep: false });
    expect(await w.shots()).toEqual([old[0]!, ...old.slice(2)].sort());
    expect(await w.post("/cleanup:keep", { assetIds: [old[0]], keep: true }, BEN)).toEqual({ changed: [], refused: [old[0]] });

    // What goes, goes to the trash, and comes back from there.
    await w.post("/assets:trash", { assetIds: old });
    expect(await w.cleanup()).toEqual({ copies: [], screenshots: [], count: 0 });
    await w.post("/assets:restore", { assetIds: old });
    expect((await w.cleanup()).count).toBe(3);
    // Nothing is left of a photo that is deleted for good.
    await w.post("/assets:trash", { assetIds: old });
    await w.post("/assets:delete", { assetIds: old });
    expect(await w.row("SELECT * FROM photos_tidy_keep")).toEqual([]);
  });

  it("finds the same file in two libraries, and keeps the one that others have", async () => {
    const w = await world();
    const [one, two] = [photo(), photo()];
    const [a, b] = [await w.make({}, one), await w.make({}, two)];
    expect((await w.cleanup()).copies).toEqual([]);
    // A second library of theirs, with both of them again.
    const [lib] = await w.row<{ library_id: string; tenant_id: string }>("SELECT library_id, tenant_id FROM photos_asset LIMIT 1");
    const second = lib!.library_id.slice(0, -1) + (lib!.library_id.endsWith("0") ? "1" : "0");
    await w.control.prepare("INSERT INTO photos_library (id, tenant_id, name, created_at) VALUES (?, ?, 'Family', 1)").bind(second, lib!.tenant_id).run();
    await w.control.prepare("INSERT INTO photos_library_member (tenant_id, library_id, user_id, role) VALUES (?, ?, ?, 'owner')").bind(lib!.tenant_id, second, ANA).run();
    const again = async (id: string) => {
      const other = id.slice(0, -1) + (id.endsWith("Z") ? "Y" : "Z");
      const columns = (await w.row<{ name: string }>("SELECT name FROM pragma_table_info('photos_asset')")).map((c) => c.name);
      await w.db.prepare(`INSERT INTO photos_asset (${columns.join(", ")}) SELECT ${columns.map((c) => (c === "id" ? `'${other}'` : c === "library_id" ? `'${second}'` : c)).join(", ")} FROM photos_asset WHERE id = ?`).bind(id).run();
      return other;
    };
    const [a2, b2] = [await again(a), await again(b)];
    await w.set(b2, { favourite: 1 });
    const of = async () => (await w.cleanup()).copies.map((g) => ({ best: g.best.id, others: g.others.map((o) => o.id) }));
    expect(await of()).toEqual(expect.arrayContaining([{ best: b2, others: [b] }]));
    expect((await w.cleanup()).count).toBe(2);
    // Once Ben is in the second library, what is there stays.
    await w.control.prepare("INSERT INTO photos_library_member (tenant_id, library_id, user_id, role) VALUES (?, ?, ?, 'viewer')").bind(lib!.tenant_id, second, BEN).run();
    expect((await of()).sort((x, y) => x.best.localeCompare(y.best))).toEqual([{ best: a2, others: [a] }, { best: b2, others: [b] }].sort((x, y) => x.best.localeCompare(y.best)));
    // With both kept, neither is one too many.
    await w.post("/cleanup:keep", { assetIds: [a, a2], keep: true });
    expect(await of()).toEqual([{ best: b2, others: [b] }]);
    await w.post("/cleanup:keep", { assetIds: [a], keep: false });
    expect((await of()).map((g) => g.others)).toEqual(expect.arrayContaining([[a], [b]]));
    await w.post("/assets:trash", { assetIds: [a, b] });
    expect(await of()).toEqual([]);
    expect((await w.json<PhotoAsset>(`/assets/${a2}`)).trashedAt).toBeNull();
  });

  it("knows nothing of libraries that a request is not about", async () => {
    const w = await world();
    const id = await w.screenshot();
    const [{ library_id: own }] = (await w.row<{ library_id: string }>("SELECT library_id FROM photos_asset LIMIT 1")) as [{ library_id: string }];
    const about = (lib: string, init: RequestInit = {}) => ({ ...init, headers: { "x-photos-libraries": lib, "content-type": "application/json" } });
    const other = `lib_${"0".repeat(26)}`;
    expect((await w.json<PhotoCleanup>("/cleanup", about(own))).count).toBe(1);
    expect(await w.json<PhotoCleanup>("/cleanup", about(other))).toEqual({ copies: [], screenshots: [], count: 0 });
    const keep = { method: "POST", body: JSON.stringify({ assetIds: [id], keep: true }) };
    expect(await w.json("/cleanup:keep", about(other, keep))).toEqual({ changed: [], refused: [id] });
    expect((await w.cleanup()).count).toBe(1);
  });

  it("refuses what it does not understand", async () => {
    const w = await world();
    const id = await w.make();
    const bad = async (path: string, body: unknown) => errorCode(await w.photos(path, { method: "POST", body: JSON.stringify(body) }));
    for (const body of [{}, { assetIds: [], keep: true }, { assetIds: [id] }, { assetIds: ["x"], keep: true }]) expect(await bad("/cleanup:keep", body)).toEqual([400, "validation_failed"]);
    for (const body of [{}, { firstDay: "2026-02-30", lastDay: "2026-03-01", answered: true }, { firstDay: "2026-03-02", lastDay: "2026-03-01", answered: true }, { firstDay: "2026-03-01", lastDay: "2026-03-02" }]) expect(await bad("/trips:answer", body)).toEqual([400, "validation_failed"]);
  });
});

describe("journeys", () => {
  /** Ten days at home in Thrissur, then three in Munnar with six photos each, by a clock five and a half hours ahead. */
  async function away() {
    const w = await world();
    const first = await w.make();
    const start = Math.floor(Date.now() / DAY) - 40;
    const columns = (await w.row<{ name: string }>("SELECT name FROM pragma_table_info('photos_asset')")).map((c) => c.name);
    let n = 0;
    const at = async (day: number, hour: number, place: { lat: number; lon: number; city: string } | null) => {
      const id = `${first.slice(0, -2)}${String(++n).padStart(2, "0")}`;
      const values: Record<string, unknown> = { id, checksum_sha1: String(n).padStart(40, "0"), taken_at: (start + day) * DAY + (hour - 5.5) * 3_600_000, tz: "+05:30", geo_lat: place?.lat ?? null, geo_lon: place?.lon ?? null };
      await w.db.prepare(`INSERT INTO photos_asset (${columns.join(", ")}) SELECT ${columns.map((c) => (c in values ? "?" : c)).join(", ")} FROM photos_asset WHERE id = ?`).bind(...columns.filter((c) => c in values).map((c) => values[c] as never), first).run();
      if (place) await w.db.prepare("INSERT INTO photos_asset_place (asset_id, tenant_id, library_id, city, state, country) SELECT id, tenant_id, library_id, ?, 'Kerala', 'IN' FROM photos_asset WHERE id = ?").bind(place.city, id).run();
      return id;
    };
    const [home, munnar] = [{ lat: 10.5276, lon: 76.2144, city: "Thrissur" }, { lat: 10.0892, lon: 77.0597, city: "Munnar" }];
    for (let d = 0; d < 10; d++) await at(d, 12, home);
    const there: string[] = [];
    // The first at one in the night: by UTC that is still the day before.
    for (let d = 10; d < 13; d++) for (let i = 0; i < 6; i++) there.push(await at(d, d === 10 && i === 0 ? 1 : 9 + i, munnar));
    const unknown = await at(11, 20, null);
    const shown = await at(11, 21, null);
    await w.set(shown, { original_name: "Screenshot_map.png" });
    const day = (d: number) => new Date((start + d) * DAY).toISOString().slice(0, 10);
    return { ...w, there, unknown, day };
  }

  it("finds days away from home, once, until they are answered for", async () => {
    const w = await away();
    const [trip, ...others] = await w.json<PhotoTrip[]>("/trips");
    expect(others).toEqual([]);
    expect(trip).toMatchObject({ firstDay: w.day(10), lastDay: w.day(12), town: "Munnar", countries: ["IN"], count: 18 });
    expect(w.there).toContain(trip!.cover.id);
    const one = await w.json<PhotoTripDetail>(`/trips/${w.day(10)}/${w.day(12)}`);
    expect(one.assetIds).toEqual([...w.there].reverse());
    expect(one.assets.map((a) => a.id)).toEqual(one.assetIds);
    expect(one.maybe.map((a) => a.id)).toEqual([w.unknown]);
    expect(await w.json("/trips", { actor: BEN })).toEqual([]);
    expect(await w.json("/trips", { headers: { "x-photos-libraries": `lib_${"0".repeat(26)}` } })).toEqual([]);

    const answer = (answered: boolean) => w.post("/trips:answer", { firstDay: w.day(10), lastDay: w.day(12), answered });
    expect(await answer(true)).toEqual({ firstDay: w.day(10), lastDay: w.day(12), answered: true });
    await answer(true);
    expect(await w.json("/trips")).toEqual([]);
    expect(await errorCode(await w.photos(`/trips/${w.day(10)}/${w.day(12)}`, {}))).toEqual([404, "not_found"]);
    await answer(false);
    expect(await w.json<PhotoTrip[]>("/trips")).toHaveLength(1);
  });
});
