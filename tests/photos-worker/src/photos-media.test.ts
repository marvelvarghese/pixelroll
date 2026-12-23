import type { InspectedFile, PhotoAsset, PhotoAssetDetail, PhotosJobs, TimelineBucket } from "@saas/contracts/photos";
import { sweepJobs } from "@photos-worker/jobs";
import { bareWebp } from "@photos-worker/derive";
import { contentDisposition, parseRange } from "@photos-worker/serve";
import { box, bytes, exifSegment, jpeg, movie, sof, tiff, u32, xmpSegment } from "../../media/src/build";
import { errorCode, pass, restoreGlobals } from "./hub-world";
import { MediaRefusal, photosWorld } from "./photos-world";

afterEach(restoreGlobals);

let shot = 0;
/** A JPEG no other test has, taken when it says. */
const photo = (at = "2023:05:01 10:00:00") => jpeg(exifSegment({ 0x010f: { ascii: `Maker ${++shot}` }, 0x8769: { ifd: { 0x9003: { ascii: at }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));
const keys = (...pairs: [string, string][]) => box("meta", box("hdlr", u32(0), u32(0), "mdta", new Uint8Array(13)), box("keys", u32(0), u32(pairs.length), ...pairs.map(([k]) => box("mdta", k))), box("ilst", ...pairs.map(([, v], i) => bytes(u32(v.length + 24), u32(i + 1), box("data", u32(1), u32(0), v)))));
const apple = (id: string) => bytes("Apple iOS\0\0\x01MM", [0, 1], [0, 17, 0, 2], u32(id.length + 1), u32(32), u32(0), id, [0]);
const liveStill = (id: string) => jpeg(exifSegment({ 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" }, 0x927c: { raw: apple(id) } } } }), sof(4000, 3000));
const liveClip = (id: string) => movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1, 10), extra: [keys(["com.apple.quicktime.content.identifier", id])] });
const text = async (r: Response) => new TextDecoder().decode(await r.arrayBuffer());

describe("what the pipeline makes", () => {
  it("fills in a photo's details, thumbnail and preview, and moves it to the month it was taken in", async () => {
    const w = await photosWorld();
    await w.connect();
    const id = await w.add(photo("2019:03:02 08:00:00"), "image/jpeg", { "x-pixelroll-filename": encodeURIComponent("Fête à Noël.jpg") });
    expect(await w.json<PhotoAsset>(`/assets/${id}`)).toMatchObject({ thumbnail: "pending", motion: false, playback: null, originalName: "Fête à Noël.jpg" });
    expect(await errorCode(await w.photos(`/assets/${id}/thumbnail`))).toEqual([404, "not_ready"]);
    expect(await w.json<PhotosJobs>("/jobs")).toEqual({ pipeline: { pending: 1, running: 0, failed: 0 }, largeVideos: { waiting: 0, running: 0, failed: 0 }, failures: [] });
    expect(await w.run()).toEqual([]);
    const a = await w.json<PhotoAssetDetail>(`/assets/${id}`);
    expect(a).toMatchObject({ thumbnail: "ready", width: 4000, height: 3000, takenAt: "2019-03-02T08:00:00.000Z", details: { localTime: "2019-03-02T08:00:00", timeZone: "+00:00", place: null, iconReason: null } });
    expect(await text(await w.photos(`/assets/${id}/thumbnail`))).toBe("webp 250");
    expect(await text(await w.photos(`/assets/${id}/preview`))).toBe("webp 1440");
    expect(await w.json<TimelineBucket[]>(`/libraries/${w.libraryId}/buckets`)).toEqual([{ bucket: "2019-03", count: 1 }]);
    expect((await w.json<PhotosJobs>("/jobs")).pipeline).toEqual({ pending: 0, running: 0, failed: 0 });
    const saved = await w.photos(`/assets/${id}/original`);
    expect(saved.headers.get("content-disposition")).toBe(`inline; filename="F_te _ No_l.jpg"; filename*=UTF-8''F%C3%AAte%20%C3%A0%20No%C3%ABl.jpg`);
  });

  it("makes a RAW's pictures from the preview in it, turned as the camera was, and reads only that", async () => {
    const w = await photosWorld();
    await w.connect();
    const preview = jpeg(sof(1620, 1080));
    const raw = new Uint8Array(3_000_000);
    raw.set(tiff({ 0x010f: { ascii: "NIKON" }, 0x0112: { short: [8] }, 0x0201: { long: [4096] }, 0x0202: { long: [preview.length] } }));
    raw.set(preview, 4096);
    const id = await w.add(raw, "application/octet-stream", { "x-pixelroll-filename": "DSC_1.NEF" });
    await w.run();
    expect(w.seen.images.map((i) => i.bytes.length)).toEqual([preview.length, preview.length]);
    expect(w.seen.images[0]!.transforms[0]).toEqual({ rotate: 270 });
    expect(await w.json<PhotoAsset>(`/assets/${id}`)).toMatchObject({ kind: "raw", mime: "image/x-nikon-nef", thumbnail: "ready" });
  });

  it.each([
    ["a RAW with no preview", tiff({ 0x010f: { ascii: "Phone" }, 0x0100: { long: [4000] }, 0x0101: { long: [3000] } }), "image/x-adobe-dng", "no_preview"],
    ["a photo over 20 MB with no smaller copy in it", bytes(jpeg(sof(16000, 12000)), new Uint8Array(21 * 1024 * 1024)), "image/jpeg", "too_large"],
  ])("gives %s an icon and a reason, not an error", async (_, file, type, reason) => {
    const w = await photosWorld();
    await w.connect();
    const id = await w.add(file, type);
    expect(await w.run()).toEqual([]);
    expect(await w.json<PhotoAssetDetail>(`/assets/${id}`)).toMatchObject({ thumbnail: "icon", details: { iconReason: reason } });
    const icon = await w.photos(`/assets/${id}/thumbnail`);
    expect([icon.status, icon.headers.get("content-type"), icon.headers.get("x-pixelroll-thumbnail")]).toEqual([200, "image/webp", "icon"]);
    expect((await icon.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it("gives an icon to what Images refuses, and tries again what it could not answer", async () => {
    const w = await photosWorld();
    await w.connect();
    w.trouble.images = new MediaRefusal(9412);
    const refused = await w.add(photo(), "image/jpeg");
    expect(await w.run()).toEqual([]);
    expect(await w.json<PhotoAssetDetail>(`/assets/${refused}`)).toMatchObject({ thumbnail: "icon", details: { iconReason: "refused_9412" } });

    w.trouble.images = new MediaRefusal(9523);
    const failed = await w.add(photo("2018:04:01 09:00:00"), "image/jpeg", { "x-pixelroll-filename": "later.jpg" });
    expect(await w.run()).toHaveLength(1);
    expect(await w.json<PhotosJobs>("/jobs")).toMatchObject({ pipeline: { failed: 1 }, failures: [{ assetId: failed, originalName: "later.jpg", reason: "media_9523", attempts: 1 }] });
    expect((await w.photos(`/assets/${failed}/thumbnail`)).headers.get("x-pixelroll-thumbnail")).toBe("icon");

    // Without its picture, it still has its date, its camera and its month.
    expect(await w.json<PhotoAssetDetail>(`/assets/${failed}`)).toMatchObject({ takenAt: "2018-04-01T09:00:00.000Z", width: 4000, height: 3000, details: { make: expect.stringContaining("Maker") } });
    expect(await w.json<TimelineBucket[]>(`/libraries/${w.libraryId}/buckets`)).toContainEqual({ bucket: "2018-04", count: 1 });
    w.trouble.images = undefined;
    expect(await w.post("/jobs:retry", { libraryId: w.libraryId })).toEqual({ started: 1, more: false });
    expect(await w.post("/jobs:retry", {})).toEqual({ started: 0, more: false }); // it is running now
    expect(await w.run()).toEqual([]);
    expect(await w.json<PhotoAsset>(`/assets/${failed}`)).toMatchObject({ thumbnail: "ready" });
    expect(await text(await w.photos(`/assets/${failed}/thumbnail`))).toBe("webp 250");
  });

  it("runs a file twice without leaving anything twice", async () => {
    const w = await photosWorld();
    await w.connect();
    const id = await w.add(photo(), "image/jpeg");
    await w.run();
    const db = Object.entries(w.env).filter(([k]) => k.startsWith("DB_IDX")).map(([, v]) => v as D1Database);
    const count = async (sql: string) => (await Promise.all(db.map((d) => d.prepare(sql).first<{ n: number }>()))).reduce((n, r) => n + r!.n, 0);
    for (const d of db) await d.prepare("UPDATE photos_asset SET pipeline_state = 'failed'").run();
    w.queue.push({ id: "again", params: { tenantId: w.tenantId, assetId: id } });
    expect(await w.run()).toEqual([]);
    expect(await count("SELECT count(*) AS n FROM photos_derivative")).toBe(2);
    expect(await count("SELECT count(*) AS n FROM photos_replica")).toBe(3);
    expect(await w.json(`/libraries/${w.libraryId}/buckets`)).toEqual([{ bucket: "2023-05", count: 1 }]);
  });

  it("sweeps up once a day what stopped without a word, and leaves alone what keeps failing", async () => {
    const w = await photosWorld();
    await w.connect();
    await w.add(photo(), "image/jpeg");
    w.queue.length = 0; // the Workflow never ran
    expect(await sweepJobs(w.env as never)).toBe(0);
    pass(2 * 60 * 60_000);
    w.trouble.images = new MediaRefusal(9523);
    expect(await sweepJobs(w.env as never)).toBe(1);
    for (let i = 0; i < 8; i++) {
      await w.run();
      pass(24 * 60 * 60_000);
      await sweepJobs(w.env as never);
    }
    expect((await w.json<PhotosJobs>("/jobs")).failures[0]).toMatchObject({ attempts: 5 });
  });
});

describe("video", () => {
  it("takes a still, and leaves H.264 to play as it is", async () => {
    const w = await photosWorld();
    await w.connect();
    const file = movie({ created: Date.UTC(2022, 2, 4) });
    const id = await w.add(file, "video/mp4");
    await w.run();
    expect(w.seen.media).toEqual([expect.objectContaining({ mode: "frame", time: "1s", bytes: file.length })]);
    expect(await w.json<PhotoAsset>(`/assets/${id}`)).toMatchObject({ kind: "video", thumbnail: "ready", playback: "original", durationMs: 2000, width: 640, height: 480 });
    expect((await (await w.photos(`/assets/${id}/playback`)).arrayBuffer()).byteLength).toBe(file.length);
  });

  it("makes a preview of what a browser may not play, and does without when that is refused", async () => {
    const w = await photosWorld();
    await w.connect();
    const hevc = (n: number) => {
      const b = movie({ seconds: 2 + n });
      b.set(new TextEncoder().encode("hvc1"), Buffer.from(b).indexOf("avc1"));
      return b;
    };
    const id = await w.add(hevc(1), "video/quicktime");
    await w.run();
    expect(w.seen.media.map((m) => [m.mode, m.duration])).toEqual([["frame", undefined], ["video", "3s"]]);
    expect(await w.json<PhotoAsset>(`/assets/${id}`)).toMatchObject({ playback: "preview" });
    const clip = await w.photos(`/assets/${id}/playback`);
    expect([clip.headers.get("content-type"), await text(clip)]).toEqual(["video/mp4", "video output"]);

    w.trouble.media = new MediaRefusal(9412);
    const other = await w.add(hevc(2), "video/quicktime");
    expect(await w.run()).toEqual([]);
    expect(await w.json<PhotoAsset>(`/assets/${other}`)).toMatchObject({ thumbnail: "icon", playback: "original" });
  });

  it("takes a video the service calls invalid for one without a picture, and any other trouble for an outage", async () => {
    const w = await photosWorld();
    await w.connect();
    // Word for word what stage said of a fragmented MP4: no code, only text.
    w.trouble.media = new Error("MEDIA_TRANSFORMATION_ERROR 9412: Could not transform media: Invalid input media");
    const invalid = await w.add(movie({ seconds: 3 }), "video/mp4");
    expect(await w.run()).toEqual([]);
    expect(await w.json<PhotoAssetDetail>(`/assets/${invalid}`)).toMatchObject({ thumbnail: "icon", playback: "original", details: { iconReason: "refused_9412" } });
    expect((await w.json<PhotosJobs>("/jobs")).pipeline.failed).toBe(0);

    const outages = [
      "MEDIA_TRANSFORMATION_ERROR 9412: Could not transform media: upstream timed out",
      "MEDIA_TRANSFORMATION_ERROR 9523: Could not transform media: Internal error",
      "MEDIA_TRANSFORMATION_ERROR 94120: Could not transform media: Invalid input media",
      "Network connection lost while reading: MEDIA_TRANSFORMATION_ERROR 9412: Invalid input media",
      "Invalid input media",
    ];
    for (const [i, message] of outages.entries()) {
      w.trouble.media = new Error(message);
      const id = await w.add(movie({ seconds: 4 + i }), "video/mp4");
      expect([message, (await w.run()).length]).toEqual([message, 1]);
      expect((await w.json<PhotosJobs>("/jobs")).failures.map((f) => f.assetId)).toContain(id);
    }
    // The service is back: those get their picture, and the invalid one is left alone.
    w.trouble.media = undefined;
    const waiting = (await w.json<PhotosJobs>("/jobs")).failures.map((f) => f.assetId);
    expect(waiting).toHaveLength(outages.length);
    await w.post("/jobs:retry", { assetIds: waiting });
    expect(await w.run()).toEqual([]);
    for (const id of waiting) expect((await w.json<PhotoAsset>(`/assets/${id}`)).thumbnail).toBe("ready");
  });

  it("marks a video over 100 MB original playback with an icon, and never reads it whole", async () => {
    const w = await photosWorld();
    await w.connect();
    const id = await w.add(movie(), "video/mp4");
    // One request takes 95 MB; larger ones will come through the side door (PXU).
    for (const [k, d] of Object.entries(w.env)) if (k.startsWith("DB_IDX")) await (d as D1Database).prepare("UPDATE photos_asset SET size_bytes = 3000000000").run();
    expect(await w.run()).toEqual([]);
    expect(w.seen.media).toEqual([]);
    expect(await w.json<PhotoAssetDetail>(`/assets/${id}`)).toMatchObject({ thumbnail: "icon", playback: "original", durationMs: 2000, details: { iconReason: "too_large" } });
  });
});

describe("a made picture", () => {
  const chunk = (type: string, body: Uint8Array) => bytes(type, u32(body.length, true), body, body.length % 2 ? [0] : []);
  const riff = (...c: Uint8Array[]) => bytes("RIFF", u32(4 + c.reduce((n, x) => n + x.length, 0), true), "WEBP", ...c);
  it("keeps no words of the original, and is still a whole WebP", () => {
    const picture = chunk("VP8 ", new Uint8Array(33).fill(5));
    const head = (flags: number) => chunk("VP8X", Uint8Array.from([flags, 0, 0, 0, 9, 0, 0, 9, 0, 0]));
    const profile = chunk("ICCP", new Uint8Array(6));
    const given = riff(head(0x2c), profile, picture, chunk("EXIF", new TextEncoder().encode("SecretCam")), chunk("XMP ", new Uint8Array(4)));
    expect(bareWebp(given)).toEqual(riff(head(0x20), profile, picture));
    for (const as of [riff(picture), new TextEncoder().encode("webp 250"), given.subarray(0, 30)]) expect(bareWebp(as).length).toBeLessThanOrEqual(as.length);
    expect(bareWebp(riff(picture))).toEqual(riff(picture));
  });
});

describe("live photos", () => {
  it.each(["still first", "video first"])("joins an iPhone's two files into one item, %s", async (order) => {
    const w = await photosWorld();
    await w.connect();
    const [still, clip] = [liveStill("LIVE-1"), liveClip("LIVE-1")];
    const ids: Record<string, string> = {};
    for (const which of order === "still first" ? ["still", "clip"] : ["clip", "still"]) {
      ids[which] = await w.add(which === "still" ? still : clip, which === "still" ? "image/jpeg" : "video/quicktime");
      await w.run();
    }
    expect(await w.json<TimelineBucket[]>(`/libraries/${w.libraryId}/buckets`)).toEqual([{ bucket: "2023-05", count: 1 }]);
    const page = await w.json<PhotoAsset[]>(`/libraries/${w.libraryId}/buckets/2023-05`);
    expect(page).toEqual([expect.objectContaining({ id: ids.still, kind: "live", motion: true })]);
    const motion = await w.photos(`/assets/${ids.still}/motion`);
    expect([motion.headers.get("content-type"), (await motion.arrayBuffer()).byteLength]).toEqual(["video/quicktime", clip.length]);
    const feed = await w.json<{ assets: Record<string, { visibility: string; motionAssetId: string | null }> }>(`/libraries/${w.libraryId}/changes`);
    expect(feed.assets[ids.still!]).toMatchObject({ visibility: "timeline", motionAssetId: ids.clip });
    expect(feed.assets[ids.clip!]).toMatchObject({ visibility: "hidden" });
  });

  it("joins only one person's own files", async () => {
    const w = await photosWorld();
    await w.connect();
    await w.share("usr_admin");
    const still = await w.add(liveStill("LIVE-2"), "image/jpeg");
    await w.add(liveClip("LIVE-2"), "video/quicktime", {}, "usr_admin");
    await w.run();
    expect(await w.json<PhotoAsset>(`/assets/${still}`)).toMatchObject({ kind: "image", motion: false });
  });

  it("takes the app's word for which video is a still's, and only for a video of theirs", async () => {
    const w = await photosWorld();
    await w.connect();
    await w.share("usr_admin");
    const clip = await w.add(movie({ created: Date.UTC(2023, 4, 1) }), "video/quicktime");
    await w.run();
    expect(await errorCode(await w.upload(photo(), "image/jpeg", { "x-pixelroll-live-video": clip }, "usr_admin"))).toEqual([400, "validation_failed"]);
    const still = await w.add(photo(), "image/jpeg", { "x-pixelroll-live-video": clip });
    await w.run();
    expect(await w.json<PhotoAssetDetail>(`/assets/${still}`)).toMatchObject({ kind: "live", motion: true, details: { motionAssetId: clip } });
    expect(await w.json(`/libraries/${w.libraryId}/buckets`)).toEqual([{ bucket: "2023-05", count: 1 }]);
  });

  it("reads photos from before again, once: those of the first pipeline, and RAW files with half their height", async () => {
    const w = await photosWorld();
    await w.connect();
    const raw = tiff({ 0x0100: { long: [4028] }, 0x0101: { long: [1324] }, 0x010f: { ascii: "NIKON" }, 0x8769: { ifd: { 0x9003: { ascii: "2002:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" } } } });
    const [d1x, first, fine] = [await w.add(raw, "image/x-nikon-nef"), await w.add(photo("2015:05:01 10:00:00"), "image/jpeg"), await w.add(photo(), "image/jpeg")];
    await w.run();
    const db = w.env.DB_IDX_00 as D1Database;
    await db.batch([
      db.prepare("UPDATE photos_asset SET height = 1324 WHERE id = ?").bind(d1x),
      db.prepare("UPDATE photos_asset SET exif = NULL WHERE id = ?").bind(first),
      db.prepare("DELETE FROM photos_asset_media WHERE asset_id = ?").bind(first),
      db.prepare("UPDATE photos_asset_media SET processed_at = 1 WHERE asset_id = ?").bind(d1x),
    ]);
    const night = Date.UTC(2026, 11, 25, 4);
    expect(await sweepJobs(w.env as never, night)).toBe(2);
    // Its picture is there all the while.
    expect(await text(await w.photos(`/assets/${first}/thumbnail`))).toBe("webp 250");
    expect(w.queue.map((q) => q.params.assetId).sort()).toEqual([d1x, first].sort());
    expect(await w.run()).toEqual([]);
    expect(await w.json<PhotoAssetDetail>(`/assets/${d1x}`)).toMatchObject({ width: 4028, height: 2648 });
    expect(await w.json<PhotoAssetDetail>(`/assets/${first}`)).toMatchObject({ details: { make: expect.stringContaining("Maker") } });
    await db.prepare("UPDATE photos_asset_media SET processed_at = ?").bind(night).run();
    expect(await sweepJobs(w.env as never, night + 86_400_000)).toBe(0);
    expect(fine).toBeTruthy();
  });

  it("gives Images a HEIC motion photo without its video, nor the head of the video's box", async () => {
    const w = await photosWorld();
    await w.connect();
    const picture = bytes(box("ftyp", "heic", u32(0), "mif1heic"), box("meta", u32(0)), box("mdat", new Uint8Array(500)));
    const clip = movie({ created: Date.UTC(2023, 4, 1) });
    const id = await w.add(bytes(picture, box("mpvd", clip)), "image/heic");
    expect(await w.run()).toEqual([]);
    expect(w.seen.images.map((i) => i.bytes.length)).toEqual([picture.length, picture.length]);
    expect(new Uint8Array(await (await w.photos(`/assets/${id}/motion`)).arrayBuffer())).toEqual(clip);
  });

  it("plays a motion photo's video from inside its file, in ranges, and keeps it out of the thumbnail", async () => {
    const w = await photosWorld();
    await w.connect();
    const clip = movie();
    const still = jpeg(xmpSegment(`<x GCamera:MicroVideoOffset="${clip.length}">`), sof(4000, 3000));
    const id = await w.add(bytes(still, clip), "image/jpeg");
    await w.run();
    expect(w.seen.images[0]!.bytes).toEqual(still);
    expect(await w.json<PhotoAsset>(`/assets/${id}`)).toMatchObject({ kind: "live", motion: true });
    expect(new Uint8Array(await (await w.photos(`/assets/${id}/motion`)).arrayBuffer())).toEqual(clip);
    const part = await w.photos(`/assets/${id}/motion`, { headers: { range: "bytes=4-7" } });
    expect([part.status, part.headers.get("content-range"), await text(part)]).toEqual([206, `bytes 4-7/${clip.length}`, "ftyp"]);
    expect(await errorCode(await w.photos(`/assets/${id}/playback`))).toEqual([404, "not_found"]);
  });
});

describe("reading files", () => {
  it.each([
    ["bytes=0-3", 10, { from: 0, to: 3 }], ["bytes=4-", 10, { from: 4, to: 9 }], ["bytes=-3", 10, { from: 7, to: 9 }], ["bytes=-30", 10, { from: 0, to: 9 }],
    ["bytes=5-99", 10, { from: 5, to: 9 }], ["bytes=10-", 10, "bad"], ["bytes=-0", 10, "bad"], ["bytes=5-2", 10, null], ["bytes=0-1,4-5", 10, null], ["items=0-1", 10, null], [null, 10, null],
  ] as const)("range %s of %i", (header, size, want) => expect(parseRange(header, size)).toEqual(want));

  it("answers a range from the original, and 416 past its end", async () => {
    const w = await photosWorld();
    await w.connect();
    const file = photo();
    const id = await w.add(file, "image/jpeg");
    const part = await w.photos(`/assets/${id}/original`, { headers: { range: "bytes=6-9" } });
    expect([part.status, part.headers.get("content-range"), part.headers.get("content-length"), await text(part)]).toEqual([206, `bytes 6-9/${file.length}`, "4", "Exif"]);
    const past = await w.photos(`/assets/${id}/original`, { headers: { range: `bytes=${file.length}-` } });
    expect([past.status, past.headers.get("content-range")]).toEqual([416, `bytes */${file.length}`]);
  });

  it("never lets a name end the header it is in", () => {
    expect(contentDisposition("inline", 'a"; x="\\é.jpg')).toBe(`inline; filename="a_; x=___.jpg"; filename*=UTF-8''a%22%3B%20x%3D%22%5C%C3%A9.jpg`);
  });
});

describe("uploading", () => {
  it("pages a burst taken in one second without losing any, past D1's 100 variables", async () => {
    const w = await photosWorld();
    await w.connect();
    const first = await w.add(photo(), "image/jpeg", { "x-pixelroll-taken-at": "2023-05-01T10:00:00Z" });
    const ids = await w.copies(first, 230);
    const got: string[] = [];
    let cursor: string | null = "";
    let pages = 0;
    while (cursor !== null) {
      const res: { data: PhotoAsset[]; meta: { cursor: string | null } } = await (await w.photos(`/libraries/${w.libraryId}/buckets/2023-05${cursor ? `?cursor=${cursor}` : ""}`)).json();
      got.push(...res.data.map((a) => a.id));
      cursor = res.meta.cursor;
      pages++;
    }
    expect(pages).toBe(2);
    expect(new Set(got)).toEqual(new Set(ids));
    expect(got).toHaveLength(230);
  });

  it("keeps one photo when the same file arrives twice at once", async () => {
    const w = await photosWorld();
    await w.connect();
    const file = photo();
    const both = await Promise.all([w.upload(file, "image/jpeg"), w.upload(file, "image/jpeg")]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await w.json(`/libraries/${w.libraryId}/buckets`)).toEqual([{ bucket: "2023-05", count: 1 }].map((b) => ({ ...b, bucket: new Date().toISOString().slice(0, 7) })));
  });

  it("inspects a file without storing it or needing storage, for members only", async () => {
    const w = await photosWorld();
    const inspect = (body: Uint8Array | string, type: string, actor?: string) => w.photos("/assets:inspect", { method: "POST", body: body as never, headers: { "content-type": type }, ...(actor ? { actor } : {}) });
    const out = ((await (await inspect(photo("2020:01:02 03:04:05"), "image/jpeg")).json()) as { data: InspectedFile }).data;
    expect(out).toMatchObject({ type: "image/jpeg", thumbnail: "ready", playback: null, metadata: { dateTimeOriginal: "2020-01-02T03:04:05", width: 4000 }, thumbnailData: `data:image/webp;base64,${btoa("webp 250")}` });
    expect(out.made.map((m) => m.kind)).toEqual(["thumb", "preview"]);
    expect(await w.json(`/libraries/${w.libraryId}/buckets`)).toEqual([]);
    expect((await inspect("x", "text/plain")).status).toBe(415);
    expect((await inspect(photo(), "image/jpeg", "usr_stranger")).status).toBe(404);
  });
});
