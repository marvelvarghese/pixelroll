import type { PhotoAsset, PhotoAssetDetail } from "@saas/contracts/photos";
import { cameraText, exposureText, lengthOf, photoName, readPlace, takenText } from "@web-console-next/components/photos/describe";
import { actsFor, allPieces, doneText, fits, inPieces, type Who } from "@web-console-next/components/photos/photo-rules";
import { filtersOn, readSearch, searchOf, writeSearch } from "@web-console-next/components/photos/search-query";
import { applyChanges } from "@web-console-next/components/photos/use-fresh-photos";
import type { PhotoSource } from "@web-console-next/components/photos/photo-source";

const base = { id: "ast_1", libraryId: "lib_mine", ownerId: "usr_me", kind: "image", takenAt: "2023-05-14T18:04:00.000Z", favourite: false, visibility: "timeline", trashedAt: null, playback: null, motion: false, stack: null, originalName: "A.jpg", copies: { verified: 2, wanted: 2 } };
const photo = (more: Partial<PhotoAsset> = {}): PhotoAsset => ({ ...base, ...more }) as PhotoAsset;
const who: Who = { userId: "usr_me", libraries: [{ id: "lib_mine", role: "owner" }, { id: "lib_edit", role: "editor" }, { id: "lib_look", role: "viewer" }] };
const theirs = (libraryId: string, more: Partial<PhotoAsset> = {}) => photo({ ownerId: "usr_other", libraryId, ...more });

describe("what may be done with a photo", () => {
  test("a partner's photo and one in a library one may only look at cannot be changed", () => {
    for (const a of [theirs("lib_theirs"), theirs("lib_look")]) {
      for (const act of ["trash", "archive", "favourite", "edit", "lock", "share", "album", "stack"] as const) expect([act, fits(act, a, who)]).toEqual([act, false]);
      expect(fits("download", a, who)).toBe(true);
    }
    expect(fits("tag", theirs("lib_look"), who)).toBe(false);
    expect(fits("tag", theirs("lib_theirs"), who)).toBe(false);
  });

  test("an editor can put a photo in the trash, but not delete it for good or lock it", () => {
    expect(fits("trash", theirs("lib_edit"), who)).toBe(true);
    expect(fits("lock", theirs("lib_edit"), who)).toBe(false);
    const gone = theirs("lib_edit", { trashedAt: "2024-01-01T00:00:00.000Z" });
    expect(fits("restore", gone, who)).toBe(true);
    expect(fits("erase", gone, who)).toBe(false);
    expect(fits("erase", photo(), who)).toBe(false);
  });

  test("a locked photo is never offered to others", () => {
    const { first, rest } = actsFor("locked", [photo({ visibility: "locked" })], who);
    expect(first).toEqual(["unlock", "trash"]);
    expect([...first, ...rest]).not.toEqual(expect.arrayContaining(["share"]));
    expect([...first, ...rest]).not.toEqual(expect.arrayContaining(["album"]));
  });

  test("only what fits those chosen is offered", () => {
    expect(actsFor("all", [], who)).toEqual({ first: [], rest: [] });
    // The picture itself: one photo at a time, no video, and none that the server cannot read.
    expect(actsFor("all", [photo()], who).first).toContain("adjust");
    expect(actsFor("all", [photo(), photo({ id: "ast_2" })], who).first).not.toContain("adjust");
    expect(actsFor("all", [photo({ kind: "video" })], who).first).not.toContain("adjust");
    expect(actsFor("all", [photo({ encrypted: { keyId: "k", fileId: "f", plainBytes: 1, metadata: null } })], who).first).not.toContain("adjust");
    expect(actsFor("all", [photo()], who).rest).not.toContain("stack");
    expect(actsFor("all", [photo(), photo({ id: "ast_2" })], who).rest).toContain("stack");
    expect(actsFor("all", [photo({ favourite: true })], who).first).toContain("unfavourite");
    expect(actsFor("trash", [photo({ trashedAt: "2024-01-01T00:00:00.000Z" })], who).first).toEqual(["restore", "erase"]);
  });

  test("says what was done, and what was not", async () => {
    expect(doneText("trash", 1, 0)).toBe("1 photo moved to the trash");
    expect(doneText("favourite", 1200, 2)).toBe("1,200 photos added to favourites. 2 are not yours to change.");
    expect(await inPieces([1, 2, 3, 4, 5], 2, async (x) => x.length)).toEqual({ done: [2, 2, 1], error: null });
    const no = new Error("no");
    const upTo = (n: number) => async (x: number[]) => {
      if (x[0]! > n) throw no;
      return x.length;
    };
    expect(await inPieces([1, 2, 3, 4, 5], 2, upTo(3))).toEqual({ done: [2, 2], error: no });
    await expect(inPieces([1, 2, 3], 2, upTo(0))).rejects.toBe(no);
    await expect(allPieces([1, 2, 3], 2, upTo(1))).rejects.toBe(no);
  });
});

describe("a photo in words", () => {
  const d = (more: object) => more as PhotoAssetDetail["details"];
  test("a screen reader hears what the badges show", () => {
    expect(photoName(photo({ favourite: true, copies: { verified: 1, wanted: 2 } }))).toBe("Photo, 14 May 2023, A.jpg, favourite, 1 of 2 copies");
    expect(photoName(photo({ playback: "preview", originalName: null }))).toBe("Video, 14 May 2023");
  });
  test("time is by the clock where it was taken", () => {
    expect(takenText(photo(), d({ localTime: "2023-05-14T23:34:00" }))).toContain("23:34");
    expect(takenText(photo())).toContain("18:04");
  });
  test("camera, exposure and length", () => {
    expect(cameraText(d({ make: "Apple", model: "iPhone 17 Pro" }))).toBe("Apple iPhone 17 Pro");
    expect(cameraText(d({ make: "NIKON CORPORATION", model: "NIKON Z 6" }))).toBe("NIKON Z 6");
    expect(exposureText(d({ fNumber: 2.8, exposureTime: "1/250", iso: 200, focalLength: 35 }))).toBe("f/2.8 · 1/250 s · ISO 200 · 35 mm");
    expect(exposureText(d({}))).toBeNull();
    expect([lengthOf(2000), lengthOf(75_000), lengthOf(3_725_000), lengthOf(null)]).toEqual(["0:02", "1:15", "1:02:05", ""]);
  });
  test("a place typed by hand", () => {
    expect(readPlace("27.7172, 85.324")).toEqual({ lat: 27.7172, lon: 85.324 });
    expect(readPlace(" ")).toBeNull();
    for (const bad of ["Kathmandu", "91, 0", "0, 181", "12"]) expect(readPlace(bad)).toBeUndefined();
  });
});

test("a search is the same in the address and in the form, and asks for whole days", () => {
  const f = readSearch(new URLSearchParams("q=ridge&kind=video&from=2024-05-01&to=2024-05-31&city=Lisbon&favourite=1&loose=x"));
  expect(readSearch(new URLSearchParams(writeSearch(f)))).toEqual(f);
  expect(filtersOn(f)).toBe(5);
  expect(searchOf(f)).toEqual({ query: "ridge", kinds: ["video"], takenAfter: "2024-05-01T00:00:00.000Z", takenBefore: "2024-06-01T00:00:00.000Z", city: "Lisbon", favourite: true });
  expect(searchOf(readSearch(new URLSearchParams("from=yesterday&kind=all")))).toBeNull();
});

test("what changed elsewhere is put right in place, and only what is new reads the list again", () => {
  const here = photo();
  const done: string[] = [];
  const source = { find: (id: string) => (id === here.id ? { section: 0, index: 0 } : null), at: () => here, patch: (a: PhotoAsset[]) => done.push(`patch ${a.length}`), remove: (ids: string[]) => done.push(`remove ${ids.join()}`) } as unknown as PhotoSource;
  const up = (asset: PhotoAsset) => ({ kind: "asset", id: asset.id, op: "upsert", at: "", asset }) as const;
  const inTimeline = (a: PhotoAsset) => a.visibility === "timeline";
  expect(applyChanges(source, [up({ ...here, favourite: true })], inTimeline)).toBe(false);
  expect(applyChanges(source, [{ kind: "asset", id: here.id, op: "delete", at: "" }], inTimeline)).toBe(false);
  expect(done).toEqual(["patch 1", "remove ast_1"]);
  expect(applyChanges(source, [up(photo({ id: "ast_new" }))], inTimeline)).toBe(true);
  expect(applyChanges(source, [up(photo({ id: "ast_new", visibility: "archive" }))], inTimeline)).toBe(false);
});
