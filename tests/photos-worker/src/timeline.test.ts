import type { PhotoAsset, TimelineBucket } from "@saas/contracts/photos";
import { exifSegment, jpeg, movie, sof } from "../../media/src/build";
import { errorCode, restoreGlobals } from "./hub-world";
import { photosWorld } from "./photos-world";

afterEach(restoreGlobals);

const BEN = "usr_admin";
let shot = 0;
/** A JPEG no other test has. */
const photo = (at: string) => jpeg(exifSegment({ 0x0131: { ascii: `t${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: at }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

async function world() {
  const w = await photosWorld();
  await w.connect();
  const add = (at: string) => w.add(photo(at), "image/jpeg");
  const clip = (at: number) => w.add(movie({ created: at }), "video/mp4");
  const update = (assetIds: string[], change: Record<string, unknown>, actor?: string) => w.post<{ refused: string[] }>("/assets:update", { assetIds, ...change }, actor);
  const months = (q = "", actor?: string) => w.json<TimelineBucket[]>(`/timeline/buckets${q}`, actor ? { actor } : {});
  const month = async (bucket: string, q = "") => (await w.json<PhotoAsset[]>(`/timeline/buckets/${bucket}${q}`)).map((a) => a.id);
  const db = w.env.DB_IDX_00 as D1Database;
  return { ...w, addAt: add, clip, update, months, month, db };
}

describe("the timeline", () => {
  it("shows only photos, or only videos, beside a person's favourites", async () => {
    const w = await world();
    const [a, b] = [await w.addAt("2023:05:01 10:00:00"), await w.addAt("2023:05:02 10:00:00")];
    const v = await w.clip(Date.UTC(2023, 3, 9));
    await w.run();
    // A live photo is a photo.
    await w.db.prepare("UPDATE photos_asset SET kind = 'live' WHERE id = ?").bind(b).run();
    expect(await w.months("?kind=video")).toEqual([{ bucket: "2023-04", count: 1 }]);
    expect(await w.months("?kind=image")).toEqual([{ bucket: "2023-05", count: 2 }]);
    expect(await w.month("2023-04", "?kind=video")).toEqual([v]);
    expect(await w.month("2023-04", "?kind=image")).toEqual([]);
    await w.update([a, v], { favourite: true });
    expect(await w.months("?kind=image&favourite=true")).toEqual([{ bucket: "2023-05", count: 1 }]);
    expect(await w.months("?kind=video&favourite=true")).toEqual([{ bucket: "2023-04", count: 1 }]);
    // Without them, the answer is what it was.
    expect(await w.months()).toEqual([{ bucket: "2023-05", count: 2 }, { bucket: "2023-04", count: 1 }]);
    for (const q of ["?kind=raw", "?kind=", "?kind=constructor", "?covers=1"]) expect(await errorCode(await w.photos(`/timeline/buckets${q}`))).toEqual([400, "validation_failed"]);
    expect(await errorCode(await w.photos("/timeline/buckets/2023-05?order=up"))).toEqual([400, "validation_failed"]);
  });

  it("gives each month a photo to stand for it, and never one that should not be seen", async () => {
    const w = await world();
    const [a, b, c, d] = [await w.addAt("2023:05:01 10:00:00"), await w.addAt("2023:05:02 10:00:00"), await w.addAt("2023:05:03 10:00:00"), await w.addAt("2023:04:01 10:00:00")];
    const cover = async (q = "", actor?: string) => Object.fromEntries((await w.months(`?covers=true${q}`, actor)).map((m) => [m.bucket, m.coverAssetId]));
    await w.run();
    await w.db.prepare("UPDATE photos_asset SET pipeline_state = 'done'").run();
    expect(await cover()).toEqual({ "2023-05": c, "2023-04": d });
    await w.update([a], { favourite: true });
    expect(await cover()).toEqual({ "2023-05": a, "2023-04": d });
    expect(await cover("&kind=video")).toEqual({});

    // Someone else in the library is not told whose favourite it is.
    await w.share(BEN, "viewer");
    expect(await cover("", BEN)).toEqual({ "2023-05": c, "2023-04": d });

    await w.update([a], { visibility: "locked" });
    expect(await cover()).toEqual({ "2023-05": c, "2023-04": d });
    expect(await cover("&visibility=locked")).toEqual({ "2023-05": null });
    await w.post("/assets:trash", { assetIds: [c] });
    expect(await cover()).toEqual({ "2023-05": b, "2023-04": d });

    // Still being made, failed, or a file nothing can show: another photo stands for the month, or none.
    await w.db.prepare("UPDATE photos_asset SET pipeline_state = 'pending' WHERE id = ?").bind(b).run();
    expect(await w.months("?covers=true")).toEqual([{ bucket: "2023-05", count: 1, coverAssetId: null }, { bucket: "2023-04", count: 1, coverAssetId: d }]);
    await w.db.prepare("INSERT INTO photos_asset_media (tenant_id, asset_id, library_id, still) SELECT tenant_id, id, library_id, 'icon' FROM photos_asset WHERE id = ? ON CONFLICT (asset_id) DO UPDATE SET still = 'icon'").bind(d).run();
    expect(await cover()).toEqual({ "2023-05": null, "2023-04": null });
  });

  it("reads a month from its oldest photo, page by page, with none twice and none left out", async () => {
    const w = await world();
    const first = await w.addAt("2023:05:01 10:00:00");
    await w.run();
    // 450 taken in the same second: only their ids tell them apart.
    const all = await w.copies(first, 450);
    const read = async (order: string) => {
      const got: string[] = [];
      for (let cursor: string | null = "", more = true; more; ) {
        const res = await w.photos(`/timeline/buckets/2023-05?order=${order}${cursor ? `&cursor=${cursor}` : ""}`);
        const page = (await res.json()) as { data: PhotoAsset[]; meta: { cursor: string | null } };
        got.push(...page.data.map((x) => x.id));
        cursor = page.meta.cursor;
        more = cursor !== null;
      }
      return got;
    };
    const [up, down] = [await read("asc"), await read("desc")];
    expect(up).toEqual([...all].sort());
    expect(down).toEqual([...up].reverse());
    expect(await w.month("2023-05")).toEqual(down.slice(0, 200));
  });

  it("answers for 50,000 photos in one read of them", async () => {
    const w = await world();
    const first = await w.addAt("2023:05:01 10:00:00");
    await w.run();
    await w.copies(first, 50_000);
    await w.db.prepare("UPDATE photos_asset SET pipeline_state = 'done', taken_at = taken_at - (rowid % 120) * 2592000000").run();
    const months = await w.months("?covers=true&kind=image");
    expect(months.reduce((n, m) => n + m.count, 0)).toBe(50_000);
    expect(months.length).toBeGreaterThan(100);
    expect(months.every((m) => m.coverAssetId)).toBe(true);
  });
});
