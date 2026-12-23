import { bytesSource, readMetadata } from "@saas/media";

/** Builds a JPEG whose APP1 holds a TIFF with the given IFD0, Exif and GPS entries. */
export function jpegWithExif(opts: { le?: boolean; make?: string; model?: string; dto?: string; offset?: string; gps?: { lat: number; lon: number } }): Uint8Array {
  const le = opts.le ?? false;
  const bytes: number[] = [];
  const u16 = (v: number) => (le ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number) => (le ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  type Entry = { tag: number; type: number; count: number; data: number[] };
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0)).concat(0);
  const rational = (pairs: [number, number][]) => pairs.flatMap(([n, d]) => [...u32(n), ...u32(d)]);
  const dms = (v: number): [number, number][] => {
    const a = Math.abs(v);
    const d = Math.floor(a);
    const m = Math.floor((a - d) * 60);
    const s = Math.round(((a - d) * 60 - m) * 60 * 1000);
    return [[d, 1], [m, 1], [s, 1000]];
  };
  // Lay out: header(8) | IFD0 | Exif IFD | GPS IFD | data area.
  const ifd0: Entry[] = [];
  if (opts.make) ifd0.push({ tag: 0x010f, type: 2, count: opts.make.length + 1, data: ascii(opts.make) });
  if (opts.model) ifd0.push({ tag: 0x0110, type: 2, count: opts.model.length + 1, data: ascii(opts.model) });
  const exifIfd: Entry[] = [];
  if (opts.dto) exifIfd.push({ tag: 0x9003, type: 2, count: 20, data: ascii(opts.dto) });
  if (opts.offset) exifIfd.push({ tag: 0x9011, type: 2, count: 7, data: ascii(opts.offset) });
  const gpsIfd: Entry[] = [];
  if (opts.gps) {
    gpsIfd.push({ tag: 1, type: 2, count: 2, data: ascii(opts.gps.lat < 0 ? "S" : "N") });
    gpsIfd.push({ tag: 2, type: 5, count: 3, data: rational(dms(opts.gps.lat)) });
    gpsIfd.push({ tag: 3, type: 2, count: 2, data: ascii(opts.gps.lon < 0 ? "W" : "E") });
    gpsIfd.push({ tag: 4, type: 5, count: 3, data: rational(dms(opts.gps.lon)) });
  }
  const size = (n: number) => 2 + 12 * n + 4;
  const ifd0At = 8;
  const n0 = ifd0.length + (exifIfd.length ? 1 : 0) + (gpsIfd.length ? 1 : 0);
  const exifAt = ifd0At + size(n0);
  const gpsAt = exifAt + (exifIfd.length ? size(exifIfd.length) : 0);
  let dataAt = gpsAt + (gpsIfd.length ? size(gpsIfd.length) : 0);
  const data: number[] = [];
  const entry = (e: Entry) => {
    const out = [...u16(e.tag), ...u16(e.type), ...u32(e.count)];
    if (e.data.length <= 4) out.push(...e.data, ...Array(4 - e.data.length).fill(0));
    else {
      out.push(...u32(dataAt + data.length));
      data.push(...e.data);
    }
    return out;
  };
  const tiff: number[] = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(ifd0At)];
  const e0 = [...ifd0];
  if (exifIfd.length) e0.push({ tag: 0x8769, type: 4, count: 1, data: u32(exifAt) });
  if (gpsIfd.length) e0.push({ tag: 0x8825, type: 4, count: 1, data: u32(gpsAt) });
  e0.sort((a, b) => a.tag - b.tag);
  const block = (es: Entry[]) => [...u16(es.length), ...es.flatMap(entry), 0, 0, 0, 0];
  tiff.push(...block(e0));
  if (exifIfd.length) tiff.push(...block(exifIfd));
  if (gpsIfd.length) tiff.push(...block(gpsIfd));
  tiff.push(...data);
  dataAt = 0;
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  bytes.push(0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1, 0xff, 0xda, 0, 2, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

const read = (b: Uint8Array) => readMetadata(bytesSource(b));

// tests/media covers the readers; these hold for the helper the photos tests share.
describe("EXIF reader", () => {
  it.each([false, true])("reads camera, capture time, offset and GPS (little-endian: %s)", async (le) => {
    const x = (await read(jpegWithExif({ le, make: "Google", model: "Pixel 9", dto: "2024:07:14 18:30:05", offset: "+05:30", gps: { lat: 9.931233, lon: -76.267304 } })))!;
    expect(x).toMatchObject({ make: "Google", model: "Pixel 9", dateTimeOriginal: "2024-07-14T18:30:05", offsetTimeOriginal: "+05:30" });
    expect(x.gps!.lat).toBeCloseTo(9.931233, 4);
    expect(x.gps!.lon).toBeCloseTo(-76.267304, 4);
  });

  it("turns capture time and offset into an instant, and gives none without them", async () => {
    const x = await read(jpegWithExif({ dto: "2024:07:14 18:30:05", offset: "+05:30" }));
    expect(new Date(x!.takenAt!).toISOString()).toBe("2024-07-14T13:00:05.000Z");
    expect((await read(jpegWithExif({ make: "X" })))!.takenAt).toBeUndefined();
  });

  it("finds nothing in a file that is not a JPEG or has no EXIF", async () => {
    expect(await read(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(await read(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 0, 0, 0, 0, 0, 0]))).toEqual({ container: "jpeg", kind: "image" });
  });

  it("survives a truncated or hostile TIFF without throwing", async () => {
    const good = jpegWithExif({ make: "Google", dto: "2024:07:14 18:30:05" });
    for (let cut = 6; cut < good.length; cut += 7) await expect(read(good.subarray(0, cut))).resolves.not.toThrow();
    const evil = new Uint8Array(good);
    evil[30] = 0xff;
    evil[31] = 0xff;
    await expect(read(evil)).resolves.toBeTruthy();
  });
});
