import { dateInName, isAlbumFolder, pairClips, pairSidecars, readAlbum, readSidecar } from "@photos-worker/imports/sidecars";

const pairs = (media: string[], jsons: string[]) => Object.fromEntries(pairSidecars(media, jsons));

describe("a Takeout's sidecars", () => {
  it.each<[string, string, string]>([
    ["as they were", "IMG_1.jpg", "IMG_1.jpg.json"],
    ["as they are since 2024", "IMG_1.jpg", "IMG_1.jpg.supplemental-metadata.json"],
    ["with the tag cut", "PXL_20230501_100000123.PORTRAIT.jpg", "PXL_20230501_100000123.PORTRAIT.jpg.supplement.json"],
    ["with the tag cut to its dot", "a", "a..json"],
    ["with the photo's own name cut", "a_very_long_name_that_somebody_gave_to_it_once_up.jpg", "a_very_long_name_that_somebody_gave_to_it_once.json"],
    ["of a second one", "IMG_1(2).jpg", "IMG_1.jpg(2).json"],
    ["of a second one, since 2024", "IMG_1(2).jpg", "IMG_1.jpg.supplemental-metadata(2).json"],
    ["of one whose number is its own", "IMG(1).jpg", "IMG(1).jpg.json"],
    ["without the photo's extension", "IMG_1.jpg", "IMG_1.json"],
    ["of a name in another script", "とても長い名前の写真ファイルですよね.jpg", "とても長い名前の写真ファイル.json"],
    ["in capitals", "IMG_1.JPG", "IMG_1.JPG.JSON"],
  ])("%s", (_what, photo, json) => {
    expect(pairs([photo], [json])).toEqual({ [photo]: json });
  });

  it("each go to their own of several that look alike", () => {
    const media = ["IMG_1.jpg", "IMG_1(1).jpg", "IMG_1-edited.jpg", "IMG_1-edited(1).jpg", "IMG_1.png", "IMG_10.jpg", "IMG_1-bearbeitet.jpg"];
    const jsons = ["IMG_1.jpg.json", "IMG_1.jpg(1).json", "IMG_1.png.supplemental-metadata.json", "metadata.json"];
    expect(pairs(media, jsons)).toEqual({ "IMG_1.jpg": "IMG_1.jpg.json", "IMG_1(1).jpg": "IMG_1.jpg(1).json", "IMG_1-edited.jpg": "IMG_1.jpg.json", "IMG_1-edited(1).jpg": "IMG_1.jpg(1).json", "IMG_1.png": "IMG_1.png.supplemental-metadata.json", "IMG_1-bearbeitet.jpg": "IMG_1.jpg.json" });
  });

  it("a short name that starts another is not taken for a cut one", () => {
    expect(pairs(["IMG_100.jpg"], ["IMG_1.json", "IMG_10.json"])).toEqual({});
  });

  it("serve both halves of a live photo", () => {
    const media = ["IMG_1.HEIC", "IMG_1.MP4", "PXL_2.MP.jpg", "PXL_2.MP", "alone.mp4"];
    expect(pairs(media, ["IMG_1.HEIC.supplemental-metadata.json", "PXL_2.MP.jpg.json", "alone.mp4.json"])).toEqual({ "IMG_1.HEIC": "IMG_1.HEIC.supplemental-metadata.json", "IMG_1.MP4": "IMG_1.HEIC.supplemental-metadata.json", "PXL_2.MP.jpg": "PXL_2.MP.jpg.json", "alone.mp4": "alone.mp4.json" });
    expect(Object.fromEntries(pairClips(media))).toEqual({ "IMG_1.HEIC": "IMG_1.MP4", "PXL_2.MP.jpg": "PXL_2.MP" });
  });

  it("are read for what they say, and never trusted to say it well", () => {
    expect(readSidecar(JSON.stringify({ title: "a.jpg", description: " Us ", photoTakenTime: { timestamp: "1551513600" }, geoData: { latitude: 0, longitude: 0 }, geoDataExif: { latitude: 27.7, longitude: 85.3 }, people: [{ name: "Ann" }, {}], favorited: true }))).toEqual({
      title: "a.jpg", description: "Us", takenAt: 1551513600000, place: { lat: 27.7, lon: 85.3 }, people: ["Ann"], favourite: true, archived: false, trashed: false, locked: false,
    });
    for (const broken of ["", "{", "[]", "null", "7", "{}"]) expect(readSidecar(broken)).toBeNull();
    expect(readSidecar(JSON.stringify({ title: 7, photoTakenTime: { timestamp: "soon" }, geoData: { latitude: 900, longitude: 1 }, people: "Ann", trashed: "yes" }))).toEqual({ people: [], favourite: false, archived: false, trashed: false, locked: false });
    expect(readAlbum(JSON.stringify({ title: "Nepal", description: "" }))).toEqual({ name: "Nepal", description: "" });
    expect(readAlbum(JSON.stringify({ title: "a.jpg", photoTakenTime: {} }))).toBeNull();
  });

  it("know a year's folder from an album", () => {
    for (const no of ["Photos from 2019", "Fotos von 2019", "Photos de 2019", "2019 年の写真", "Trash", "Papierkorb", "Archive"]) expect([no, isAlbumFolder(no)]).toEqual([no, false]);
    for (const yes of ["Nepal", "Summer 2019", "2019", "Untitled(3)"]) expect([yes, isAlbumFolder(yes)]).toEqual([yes, true]);
  });

  it.each([
    ["IMG_20190302_080000.jpg", Date.UTC(2019, 2, 2, 8)], ["PXL_20230501_100000123.jpg", Date.UTC(2023, 4, 1, 10)], ["WhatsApp Image 2019-03-02 at 08.00.01.jpeg", Date.UTC(2019, 2, 2, 8, 0, 1)],
    ["IMG-20190302-WA0001.jpg", Date.UTC(2019, 2, 2, 12)], ["20190231_080000.jpg", undefined], ["DSC01234.jpg", undefined], ["1234567890123.jpg", undefined],
  ])("a date in the name %s", (name, at) => {
    expect(dateInName(name)).toBe(at);
  });
});
