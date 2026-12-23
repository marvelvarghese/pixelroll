import type { PhotoAlbum, PhotoAsset, PhotoAssetDetail, PhotoTag } from "@saas/contracts/photos";
import type { PhotoImport } from "@saas/contracts/photos-imports";
import { LIMITS } from "@photos-worker/imports/bring";
import { movie } from "../../media/src/build";
import { data, errorCode, restoreGlobals } from "./hub-world";
import { importsWorld, liveClip, liveStill, shot, type ImportsWorld } from "./imports-world";
import { side, zipOf, type Put } from "./takeout-zip";

const { small } = LIMITS;
afterEach(() => {
  LIMITS.small = small;
  restoreGlobals();
});
const P = "Takeout/Google Photos";
const T = Date.UTC(2019, 2, 2, 8);

/** A connection with these archives in "exports", taken in. */
async function takeout(zips: Record<string, Put[] | Uint8Array>, over: { into?: ImportsWorld; folder?: string } = {}) {
  const w = over.into ?? (await importsWorld());
  if (!over.into) await w.bucket("a", "primary");
  for (const [name, z] of Object.entries(zips)) w.put("a", `exports/${name}`, Array.isArray(z) ? zipOf(z) : z);
  const before = w.theirs("a");
  const con = (await data<{ id: string }[]>(await w.call("/storage/connections")))[0]!;
  const res = await w.photos(`/libraries/${w.libraryId}/imports`, { method: "POST", body: JSON.stringify({ kind: "takeout", connectionId: con.id, folder: over.folder ?? "exports" }) });
  if (res.status !== 201) throw new Error(`${res.status} ${await res.text()}`);
  const { id } = ((await res.json()) as { data: PhotoImport }).data;
  const errors = [...(await w.work()), ...(await w.run())];
  if (errors.length) throw errors[0]!;
  return { ...w, id, before, done: await w.look(id) };
}
const outcome = async (w: Pick<ImportsWorld, "items">, id: string) => Object.fromEntries((await w.items(id)).map((i) => [i.name.split("/").pop(), i.reason ?? i.state]));
const named = async (w: ImportsWorld, name: string) => {
  const [r] = await w.rows<{ id: string }>("SELECT id FROM photos_asset WHERE original_name = ?", name);
  return w.json<PhotoAssetDetail>(`/assets/${r!.id}`);
};
const inAlbums = async (w: ImportsWorld) =>
  Object.fromEntries(await Promise.all((await w.json<PhotoAlbum[]>("/albums")).map(async (a) => [a.name, (await w.json<PhotoAsset[]>(`/albums/${a.id}/assets`)).map((p) => p.originalName).sort()])));

describe("a Google Takeout", () => {
  it("comes in with the dates, places, words, albums and people of its sidecars, and its archives stay as they are", async () => {
    const about = side({ title: "a.jpg", description: "At the lake", geoData: { latitude: 27.7, longitude: 85.3 }, people: [{ name: "Ann" }], favorited: true });
    const w = await takeout({
      "takeout-001.zip": [
        { name: `${P}/Photos from 2019/a.jpg`, body: shot(1, "2015:01:01 00:00:00") },
        { name: `${P}/Photos from 2019/a.jpg.supplemental-metadata.json`, body: about },
        { name: `${P}/Photos from 2019/b.jpg`, body: shot(2), stored: true },
        { name: `${P}/Photos from 2019/b.jpg.json`, body: side({ title: "b.jpg", archived: true }) },
        { name: `${P}/Nepal/metadata.json`, body: JSON.stringify({ title: "Nepal: 2019", description: "A trip", access: "protected" }) },
        { name: `${P}/Nepal/a.jpg`, body: shot(1, "2015:01:01 00:00:00") },
        { name: `${P}/Nepal/a.jpg.supplemental-metadata.json`, body: about },
        { name: "Takeout/archive_browser.html", body: "<html>" },
        { name: "Takeout/Drive/not a photo of mine.jpg", body: shot(77) },
      ],
    });
    expect(w.done).toMatchObject({ kind: "takeout", state: "done", source: { folder: "exports" }, counts: { found: 2, added: 2, skipped: 0, failed: 0, otherFiles: 2 } });
    expect(await named(w, "a.jpg")).toMatchObject({ takenAt: "2019-03-02T08:00:00.000Z", favourite: true, details: { description: "At the lake" } });
    expect(await named(w, "b.jpg")).toMatchObject({ visibility: "archive", takenAt: "2019-03-02T08:00:00.000Z" });
    expect(await w.rows("SELECT geo_lat AS lat, geo_lon AS lon FROM photos_asset WHERE original_name = 'a.jpg'")).toEqual([{ lat: 27.7, lon: 85.3 }]);
    expect(await inAlbums(w)).toEqual({ "Nepal: 2019": ["a.jpg"] });
    expect((await w.json<PhotoTag[]>("/tags")).map((t) => t.name)).toEqual(["People/Ann"]);
    expect(w.theirs("a")).toEqual(w.before);
  });

  it("keeps the words of a photo that is there twice and has them once", async () => {
    const w = await takeout({ "t.zip": [{ name: `${P}/Album/a.jpg`, body: shot(1) }, { name: `${P}/Photos from 2019/z.jpg`, body: shot(1) }, { name: `${P}/Photos from 2019/z.jpg.json`, body: side({ title: "z.jpg", description: "Kept" }) }] });
    expect(w.done.counts).toMatchObject({ found: 2, added: 1, duplicate: 1 });
    expect((await named(w, "z.jpg")).details.description).toBe("Kept");
    expect(await inAlbums(w)).toEqual({ Album: ["z.jpg"] });
  });

  it("is put together again when it is spread over several archives", async () => {
    const photo = (n: number) => ({ name: `${P}/Nepal/${n}.jpg`, body: shot(n, "2015:01:01 00:00:00") });
    const about = (n: number) => ({ name: `${P}/Nepal/${n}.jpg.json`, body: side({ title: `${n}.jpg` }, T + n * 1000) });
    const w = await takeout({
      "takeout-1.zip": [photo(1), about(2)],
      "takeout-2.zip": zipOf([photo(2), about(1), { name: `${P}/Nepal/metadata.json`, body: JSON.stringify({ title: "Nepal" }) }], { zip64: true, comment: "made by hand" }),
      "takeout-3.zip": [photo(3), about(3)],
    });
    expect(w.done.counts).toMatchObject({ found: 3, added: 3 });
    expect(await inAlbums(w)).toEqual({ Nepal: ["1.jpg", "2.jpg", "3.jpg"] });
    expect((await w.rows<{ t: number }>("SELECT taken_at AS t FROM photos_asset ORDER BY original_name")).map((r) => r.t - T)).toEqual([1000, 2000, 3000]);
    // A second time it adds nothing, and fills the same album.
    const again = await takeout({}, { into: w });
    expect(again.done.counts).toMatchObject({ found: 3, added: 0, duplicate: 3 });
    expect(await inAlbums(w)).toEqual({ Nepal: ["1.jpg", "2.jpg", "3.jpg"] });
  });

  it("keeps what is locked locked, and leaves the trash behind", async () => {
    const w = await takeout({
      "t.zip": [
        { name: `${P}/Locked Folder/secret.jpg`, body: shot(1) },
        { name: `${P}/Photos from 2019/secret2.jpg`, body: shot(2) }, { name: `${P}/Photos from 2019/secret2.jpg.json`, body: side({ inLockedFolder: true, people: [{ name: "Ann" }] }) },
        { name: `${P}/Trash/gone.jpg`, body: shot(3) }, { name: `${P}/Trash/gone.jpg.json`, body: side({ trashed: true }) },
      ],
    });
    expect(await outcome(w, w.id)).toEqual({ "secret.jpg": "added", "secret2.jpg": "added", "gone.jpg": "trashed_there" });
    expect(await w.rows("SELECT visibility AS v FROM photos_asset")).toEqual([{ v: "locked" }, { v: "locked" }]);
    expect([await inAlbums(w), await w.json("/tags"), await w.json(`/libraries/${w.libraryId}/buckets`)]).toEqual([{}, [], []]);
  });

  it("joins live photos, keeps a camera's two files of one name apart, and wants a motion photo's video only once", async () => {
    const clip = (n: number) => movie({ brand: "isom", created: Date.UTC(2020, 1, n) });
    const Y = `${P}/Photos from 2023`;
    const w = await takeout({
      "t.zip": [
        { name: `${Y}/IMG_1.jpg`, body: liveStill("X") }, { name: `${Y}/IMG_1.MP4`, body: liveClip("X") }, { name: `${Y}/IMG_1.jpg.json`, body: side({ title: "IMG_1.jpg" }, Date.UTC(2023, 4, 1, 10)) },
        { name: `${Y}/DSC_2.jpg`, body: shot(2) }, { name: `${Y}/DSC_2.MP4`, body: clip(2) }, { name: `${Y}/DSC_2.jpg.json`, body: side({ title: "DSC_2.jpg" }) }, { name: `${Y}/DSC_2.MP4.json`, body: side({ title: "DSC_2.MP4" }) },
        { name: `${Y}/PXL_3.MP.jpg`, body: shot(3) }, { name: `${Y}/PXL_3.MP`, body: clip(3) }, { name: `${Y}/PXL_3.MP.jpg.json`, body: side({ title: "PXL_3.MP.jpg" }) },
      ],
    });
    expect(await w.rows("SELECT original_name AS n, kind, visibility AS v FROM photos_asset ORDER BY n")).toEqual([
      { n: "DSC_2.MP4", kind: "video", v: "timeline" }, { n: "DSC_2.jpg", kind: "image", v: "timeline" }, { n: "IMG_1.MP4", kind: "video", v: "hidden" }, { n: "IMG_1.jpg", kind: "live", v: "timeline" }, { n: "PXL_3.MP", kind: "video", v: "hidden" }, { n: "PXL_3.MP.jpg", kind: "live", v: "timeline" },
    ]);
  });

  it("finds a date where the sidecar has none", async () => {
    const plain = (n: number) => { const b = shot(n); return b; };
    const nodate = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0, 4, n >> 8, n & 255, 0xff, 0xd9, 0, 0, 0, 0, 0, 0]);
    const w = await takeout({
      "t.zip": [
        { name: `${P}/Photos from 2012/own.jpg`, body: plain(1) }, { name: `${P}/Photos from 2012/own.jpg.json`, body: "{ broken" },
        { name: `${P}/Photos from 2012/IMG_20120304_050607.jpg`, body: nodate(2) },
        { name: `${P}/Photos from 2012/nothing.jpg`, body: nodate(3) }, { name: `${P}/Photos from 2012/nothing.jpg.json`, body: side({ title: "nothing.jpg", photoTakenTime: {} }) },
        { name: `${P}/Photos from 2012/old.jpg`, body: nodate(4) }, { name: `${P}/Photos from 2012/old.jpg.json`, body: side({ title: "old.jpg" }, "-1000000000") },
      ],
    });
    expect(Object.fromEntries((await w.rows<{ n: string; t: number }>("SELECT original_name AS n, taken_at AS t FROM photos_asset")).map((r) => [r.n, new Date(r.t).toISOString()]))).toEqual({
      "own.jpg": "2019-03-02T08:00:00.000Z", "IMG_20120304_050607.jpg": "2012-03-04T05:06:07.000Z", "nothing.jpg": "2012-01-01T12:00:00.000Z", "old.jpg": "1938-04-24T22:13:20.000Z",
    });
  });

  it.each([["deflated", false], ["stored", true]])("a large file that is %s goes straight through, never held", async (_how, stored) => {
    LIMITS.small = 50_000;
    const body = new Uint8Array(12_000_000);
    for (let i = 0; i < body.length; i += 97) body[i] = (i * 31) & 255;
    body.set(movie({ brand: "isom", created: Date.UTC(2022, 1, 3) }));
    const w = await takeout({ "t.zip": [{ name: `${P}/Photos from 2020/long.mp4`, body, stored }, { name: `${P}/Photos from 2020/long.mp4.json`, body: side({ title: "long.mp4", description: "The match" }) }] });
    expect(w.done.counts).toMatchObject({ added: 1, failed: 0, skipped: 0 });
    expect(await named(w, "long.mp4")).toMatchObject({ sizeBytes: body.length, takenAt: "2019-03-02T08:00:00.000Z", details: { description: "The match" } });
    expect(Buffer.from(await (await w.photos(`/assets/${(await named(w, "long.mp4")).id}/original`)).arrayBuffer()).equals(Buffer.from(body))).toBe(true);
  }, 30_000);
});

describe("an archive nobody should trust", () => {
  const good = { name: `${P}/Photos from 2019/good.jpg`, body: shot(1) };

  it("names are never places, and what is not Google Photos' is not looked at", async () => {
    const w = await takeout({
      "t.zip": [good, { name: `../../../etc/passwd.jpg`, body: shot(2) }, { name: `${P}/../../x/y.jpg`, body: shot(3) }, { name: `/${P}/abs/z.jpg`, body: shot(4) }, { name: `${P}/Photos from 2019/..\\..\\win.jpg`, body: shot(5) }, { name: `Takeout/Mail/a/b.jpg`, body: shot(6) }],
    });
    expect((await w.rows<{ n: string }>("SELECT original_name AS n FROM photos_asset ORDER BY n")).map((r) => r.n)).toEqual(["good.jpg", "win.jpg"]);
    expect(w.originals("a").filter((k) => !k.startsWith("pix/exports/")).every((k) => /^pix\/[\w/-]+ast_\w+\.jpg$/.test(k))).toBe(true);
  });

  it("a file that is not what the list says is left out, with why, and the others come", async () => {
    const at = (n: string) => `${P}/Photos from 2019/${n}.jpg`;
    const big = new Uint8Array(3_000_000);
    const w = await takeout({
      "t.zip": [
        good,
        { name: at("bomb"), body: big, lie: { size: 1000 } },
        { name: at("short"), body: shot(2), lie: { size: 5000 } },
        { name: at("sum"), body: shot(3), lie: { crc: 7 } },
        { name: at("elsewhere"), body: shot(4), lie: { at: 3 } },
        { name: at("locked up"), body: shot(5), lie: { flags: 0x801 } },
        { name: at("other method"), body: shot(6), lie: { method: 12 } },
        { name: at("not deflate"), body: shot(7), stored: true, lie: { method: 8 } },
      ],
    });
    expect(await outcome(w, w.id)).toEqual({ "good.jpg": "added", ...Object.fromEntries(["bomb", "short", "sum", "elsewhere", "locked up", "other method", "not deflate"].map((n) => [`${n}.jpg`, "damaged"])) });
    expect(w.done.state).toBe("done");
  });

  it("says which archives it could not use", async () => {
    const whole = zipOf([good, { name: `${P}/Photos from 2019/b.jpg`, body: shot(2) }]);
    const w = await takeout({
      "good.zip": [good], "cut.zip": whole.slice(0, whole.length - 60), "text.zip": new TextEncoder().encode("not a zip at all"), "other.zip": [{ name: "Documents/a.jpg", body: shot(9) }], "old.tgz": new Uint8Array(100),
      "outside.zip": zipOf([{ ...good, lie: { at: 4_000_000 } }]),
    });
    expect(await outcome(w, w.id)).toEqual({ "good.jpg": "added", "cut.zip": "damaged", "text.zip": "damaged", "outside.zip": "damaged", "other.zip": "not_takeout", "old.tgz": "unsupported_type" });
  });

  it("is only for someone who may see the storage's folders", async () => {
    const w = await takeout({ "t.zip": [good] });
    const con = (await data<{ id: string }[]>(await w.call("/storage/connections")))[0]!;
    const start = (actor: string) => w.photos(`/libraries/${w.libraryId}/imports`, { method: "POST", body: JSON.stringify({ kind: "takeout", connectionId: con.id, folder: "exports" }), actor });
    expect((await errorCode(await start("usr_viewer")))[0]).toBeGreaterThanOrEqual(403);
  });
});
