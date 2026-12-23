import { bytesSource, iso6709, rangedSource, readMetadata, ReadBudgetError, sniff, tiffOf, typeOf } from "@saas/media";
import { box, bytes, exifSegment, jpeg, movie, segment, sof, tiff, u16, u32, xmpSegment, type Tags } from "./build";

const read = (b: Uint8Array, type?: string) => readMetadata(bytesSource(b), type);
const dms = (d: number, m: number, s: number): [number, number][] => [[d, 1], [m, 1], [s * 100, 100]];

const CAMERA: Tags = {
  0x010f: { ascii: "Google" }, 0x0110: { ascii: "Pixel 9" }, 0x0112: { short: [6] },
  0x8769: { ifd: { 0x829a: { ratio: [[1, 250]] }, 0x829d: { ratio: [[17, 10]] }, 0x8827: { short: [64] }, 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+05:30" }, 0x920a: { ratio: [[69, 10]] } } },
  0x8825: { ifd: { 1: { ascii: "S" }, 2: { ratio: dms(33, 51, 24.42) }, 3: { ascii: "W" }, 4: { ratio: dms(70, 30, 0) }, 6: { ratio: [[123, 10]] } } },
};

describe("a RAW's size", () => {
  // Found by the corpus on stage: a FinePix S7000 states 4048x1520, a D1X 4028x1324.
  it.each([
    ["pixels twice as tall as wide", 4028, 1324, undefined, [4028, 2648]],
    ["the same, held upright", 4028, 1324, 6, [2648, 4028]],
    ["square pixels", 6000, 4000, undefined, [6000, 4000]],
    ["a wide crop", 3840, 1600, undefined, [3840, 1600]],
  ])("is the picture's, for %s", async (_, w, h, turned, want) => {
    const tags: Tags = { 0x0100: { long: [w] }, 0x0101: { long: [h] }, 0x010f: { ascii: "NIKON" }, ...(turned ? { 0x0112: { short: [turned] } } : {}) };
    const m = await read(tiff(tags), "image/x-nikon-nef");
    expect([m?.width, m?.height]).toEqual(want);
  });

  it("is left alone in a photo that is not a RAW: a panorama is that wide", async () => {
    expect(await read(jpeg(sof(12000, 2000)))).toMatchObject({ width: 12000, height: 2000 });
  });
});

describe("when a photo was taken, exactly", () => {
  const at = (more: Tags) => read(jpeg(exifSegment({ 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, ...more } } }), sof(4000, 3000)));
  it.each([["348", 348], ["5", 500], ["07", 70], ["123456", 123], ["  ", 0], ["x", 0]])("reads %j after the point", async (digits, ms) => {
    const m = await at({ 0x9291: { ascii: digits }, 0x9011: { ascii: "+02:00" } });
    expect(m?.takenAt).toBe(Date.UTC(2023, 4, 1, 8) + ms);
  });

  /** Nikon's own notes: a TIFF of their own, whose tag 0x24 is minutes from UTC and summer time. */
  const nikon = (clock: number[]) => bytes("Nikon\0", [2, 0x10, 0, 0], "MM", [0, 42], u32(8), u16(1), u16(0x24), u16(7), u32(4), clock, u32(0), new Uint8Array(20));
  it.each([
    ["in winter", [0x01, 0x4a, 0, 0], "+05:30"],
    ["in summer", [0xfe, 0xd4, 1, 0], "-04:00"], // Philadelphia: 300 minutes behind, and an hour on
    ["that is no zone", [0x7f, 0xff, 0, 0], undefined],
  ])("takes a Nikon's zone %s from its own notes", async (_, clock, want) => {
    expect((await at({ 0x927c: { raw: nikon(clock) } }))?.offsetTimeOriginal).toBe(want);
    // The standard tag, where there is one, comes first.
    expect((await at({ 0x927c: { raw: nikon(clock) }, 0x9011: { ascii: "+09:00" } }))?.offsetTimeOriginal).toBe("+09:00");
  });
});

describe("EXIF in a JPEG", () => {
  it.each([["big", false], ["little", true]])("reads %s-endian tags, place and time, and turns the size", async (_, le) => {
    const m = await read(jpeg(exifSegment(CAMERA, le), sof(4000, 3000)));
    expect(m).toMatchObject({
      container: "jpeg", kind: "image", make: "Google", model: "Pixel 9", orientation: 6, width: 3000, height: 4000,
      exposureTime: "1/250", fNumber: 1.7, iso: 64, focalLength: 6.9, dateTimeOriginal: "2023-05-01T10:00:00", offsetTimeOriginal: "+05:30",
      gps: { lat: -33.856783, lon: -70.5, alt: 12.3 },
    });
    expect(new Date(m!.takenAt!).toISOString()).toBe("2023-05-01T04:30:00.000Z");
  });

  it("works the offset out from the GPS clock, and only from one close to a real offset", async () => {
    const at = (h: number, min: number): Tags => ({ 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 12:00:20" } } }, 0x8825: { ifd: { 7: { ratio: [[h, 1], [min, 1], [0, 1]] }, 29: { ascii: "2023:05:01" } } } });
    expect((await read(jpeg(exifSegment(at(6, 29)), sof(10, 10))))!.offsetTimeOriginal).toBe("+05:30");
    expect((await read(jpeg(exifSegment(at(6, 38)), sof(10, 10))))!.offsetTimeOriginal).toBeUndefined();
  });

  it("takes no meaning from zeros: a camera without a clock, a GPS without a fix, a lens without a contact", async () => {
    const m = await read(jpeg(exifSegment({ 0x8769: { ifd: { 0x9003: { ascii: "0000:00:00 00:00:00" }, 0x829d: { ratio: [[0, 1]] }, 0x829a: { ratio: [[1, 0]] } } }, 0x8825: { ifd: { 1: { ascii: "N" }, 2: { ratio: dms(0, 0, 0) }, 3: { ascii: "E" }, 4: { ratio: dms(0, 0, 0) } } } }), sof(10, 10)));
    expect(m).toEqual({ container: "jpeg", kind: "image", width: 10, height: 10 });
  });

  it("takes a person's words from XMP, however they are written", async () => {
    const xml = `<rdf:Description xmp:Rating='5' tiff:Make="Leica"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Tea &amp; caf&#233;</rdf:li></rdf:Alt></dc:title><dc:subject><rdf:Bag><rdf:li>a</rdf:li><rdf:li>b</rdf:li></rdf:Bag></dc:subject><exif:DateTimeOriginal>2020-02-29T01:02:03Z</exif:DateTimeOriginal></rdf:Description>`;
    expect(await read(jpeg(xmpSegment(xml), sof(10, 10)))).toMatchObject({ rating: 5, make: "Leica", title: "Tea & café", keywords: ["a", "b"], dateTimeOriginal: "2020-02-29T01:02:03", offsetTimeOriginal: "+00:00" });
  });
});

describe("motion photos", () => {
  const clip = movie();
  it("believes an offset only where a video starts", async () => {
    const still = (back: number) => jpeg(xmpSegment(`<x GCamera:MicroVideoOffset="${back}">`), sof(10, 10));
    const good = bytes(still(clip.length), clip);
    expect((await read(good))!.motion).toEqual({ offset: good.length - clip.length, length: clip.length });
    expect((await read(bytes(still(clip.length - 3), clip)))!.motion).toBeUndefined();
    expect((await read(bytes(still(999_999), clip)))!.motion).toBeUndefined();
  });
});

describe("video", () => {
  const keys = (...pairs: [string, string][]) => box("meta", box("hdlr", u32(0), u32(0), "mdta", new Uint8Array(13)), box("keys", u32(0), u32(pairs.length), ...pairs.map(([k]) => box("mdta", k))), box("ilst", ...pairs.map(([, v], i) => bytes(u32(v.length + 24), u32(i + 1), box("data", u32(1), u32(0), v)))));

  it("reads Apple's keys: when with its zone, where, and a Live Photo's id", async () => {
    const m = await read(movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1, 4, 30), extra: [keys(["com.apple.quicktime.creationdate", "2023-05-01T10:00:00+0530"], ["com.apple.quicktime.location.ISO6709", "+09.9312+076.2673+005.1/"], ["com.apple.quicktime.content.identifier", "ABC-1"])] }));
    expect(m).toMatchObject({ container: "quicktime", kind: "video", width: 640, height: 480, durationMs: 2000, fps: 30, videoCodec: "avc1", dateTimeOriginal: "2023-05-01T10:00:00", offsetTimeOriginal: "+05:30", contentId: "ABC-1", gps: { lat: 9.9312, lon: 76.2673, alt: 5.1 } });
    expect(m!.takenAt).toBe(Date.UTC(2023, 4, 1, 4, 30));
  });

  it("falls back to the header's clock, and to nothing when it was never set", async () => {
    expect((await read(movie({ created: Date.UTC(2022, 2, 4) })))!.takenAt).toBe(Date.UTC(2022, 2, 4));
    expect((await read(movie()))!.takenAt).toBeUndefined();
  });

  it("finds moov after gigabytes of picture without reading them", async () => {
    const big = 3 * 2 ** 30;
    const tail = movie().subarray(16);
    const head = bytes(box("ftyp", "isom", u32(0)), u32(1), "mdat", u32(Math.floor(big / 2 ** 32)), u32(big % 2 ** 32));
    const size = 16 + big + tail.length;
    let fetched = 0;
    const src = rangedSource(size, async (offset, length) => {
      fetched += length;
      const out = new Uint8Array(length);
      for (const [at, part] of [[0, head], [16 + big, tail]] as const) {
        const from = Math.max(offset, at);
        const to = Math.min(offset + length, at + part.length);
        if (from < to) out.set(part.subarray(from - at, to - at), from - offset);
      }
      return out;
    });
    expect((await readMetadata(src))!.durationMs).toBe(2000);
    expect(fetched).toBeLessThan(512 * 1024);
  });

  it.each([["+27.5916+086.5640+8850/", { lat: 27.5916, lon: 86.564, alt: 8850 }], ["-33.8568-070.5000/", { lat: -33.8568, lon: -70.5 }], ["+00.0000+000.0000/", undefined], ["+95.0+010.0/", undefined], ["here", undefined]])("ISO 6709 %s", (s, want) => {
    expect(iso6709(s)).toEqual(want);
  });
});

describe("RAW", () => {
  const preview = jpeg(sof(1620, 1080));
  const lossless = jpeg(sof(6000, 4000, 0xc3));

  it("takes the preview, not the sensor's lossless JPEG", async () => {
    const at = 4096;
    const head = tiff({ 0x00fe: { long: [1] }, 0x010f: { ascii: "NIKON" }, 0x0201: { long: [at] }, 0x0202: { long: [preview.length] }, 0x014a: { ifd: { 0x0100: { long: [6000] }, 0x0101: { long: [4000] }, 0x0103: { short: [7] }, 0x0111: { long: [8192] }, 0x0117: { long: [lossless.length] } } } });
    const file = new Uint8Array(8192 + lossless.length);
    file.set(head);
    file.set(preview, at);
    file.set(lossless, 8192);
    const m = await read(file, "image/x-nikon-nef");
    expect(m).toMatchObject({ kind: "raw", width: 6000, height: 4000 });
    expect(m!.previews).toEqual([{ offset: at, length: preview.length, width: 1620, height: 1080, orientation: null }]);
    expect((await read(file, "image/tiff"))!.kind).toBe("image");
  });

  it("wraps plain pixels in a TIFF that reads back", async () => {
    const m = await read(tiffOf(4, 2, new Uint8Array(24)), "image/x-adobe-dng");
    expect(m).toMatchObject({ width: 4, height: 2, bitmap: { width: 4, height: 2, strips: [{ offset: 144, length: 24 }] } });
  });
});

describe("damaged and hostile files", () => {
  const samples: [string, Uint8Array, string][] = [
    ["jpeg", jpeg(exifSegment(CAMERA), xmpSegment('<x xmp:Rating="3">'), sof(400, 300)), "image/jpeg"],
    ["dng", tiff({ ...CAMERA, 0x014a: { long: [8, 8, 9, 0xffffffff] } }), "image/x-adobe-dng"],
    ["mp4", movie({ extra: [box("udta", box("\xa9xyz", u16(8), u16(0), "+10+020/"))] }), "video/mp4"],
    ["heic", bytes(box("ftyp", "heic", u32(0)), box("meta", u32(0), box("pitm", u32(0), u16(1)), box("iinf", u32(0), u16(1), box("infe", [2, 0, 0, 0], u16(1), u16(0), "Exif\0")), box("iloc", u32(0), [0x44, 0], u16(1), u16(1), u16(0), u16(1), u32(20), u32(400)))), "image/heic"],
  ];

  it.each(samples)("%s: never throws and never hangs, whatever is cut or changed", async (_, file, type) => {
    for (let n = 0; n <= file.length; n += 3) await read(file.subarray(0, n), type);
    let seed = 7;
    const next = () => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0;
      return (seed ^ (seed >>> 13)) >>> 0;
    };
    for (let i = 0; i < 1500; i++) {
      const b = file.slice();
      for (let k = 0; k < 4; k++) b[12 + (next() % (b.length - 12))] = [0, 0xff, 0x7f, next() & 255][next() % 4]!;
      await read(b, type);
    }
  });

  it("stops a file that asks for too much reading", async () => {
    const src = rangedSource(1e9, async (_, n) => new Uint8Array(n), 1024 * 1024);
    await expect(src.read(0, 2 * 1024 * 1024)).rejects.toBeInstanceOf(ReadBudgetError);
  });

  it("answers null for what is not a photo or video", async () => {
    expect(await read(new TextEncoder().encode("<!doctype html><title>x</title>"))).toBeNull();
    expect(await read(new Uint8Array(0))).toBeNull();
  });
});

describe("types", () => {
  it.each([
    ["image/jpeg", "a.jpg", "image/jpeg"], ["image/jpg", null, "image/jpeg"], ["IMAGE/HEIC; x=1", null, "image/heic"],
    ["application/octet-stream", "IMG_1.DNG", "image/x-adobe-dng"], ["", "x.cr3", "image/x-canon-cr3"], ["image/tiff", "x.nef", "image/x-nikon-nef"], ["image/x-raw", "x.arw", "image/x-sony-arw"],
    ["image/jpeg", "x.dng", "image/jpeg"], ["text/html", "x.html", null], ["text/html", "x.jpg", null], ["", null, null],
  ])("%s %s → %s", (said, name, want) => expect(typeOf(said, name)).toBe(want));

  it("tells containers apart", () => {
    const ftyp = (b: string) => sniff(box("ftyp", b, u32(0)));
    expect([ftyp("heic"), ftyp("avif"), ftyp("crx "), ftyp("qt  "), ftyp("isom"), sniff(segment(0xd8))]).toEqual(["heif", "avif", "cr3", "quicktime", "mp4", null]);
  });
});
