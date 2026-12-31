import { lookAddress, lookOf, noneWords, onlyWords, yearsOf } from "@web-console-next/components/photos/looks";

const look = (q: string) => lookOf(new URLSearchParams(q));

describe("what the page of photos shows, by its address", () => {
  test("only what makes sense is taken from it", () => {
    expect(look("")).toEqual({ reach: "all", only: [], at: null });
    expect(look("view=years&only=videos,favourites,cats&at=2024")).toEqual({ reach: "years", only: ["favourites", "videos"], at: "2024" });
    expect(look("view=weeks&only=&at=2024-13")).toEqual({ reach: "all", only: [], at: null });
    for (const at of ["2024-5", "24", "2024-05-01", "<b>"]) expect(look(`at=${encodeURIComponent(at)}`).at).toBeNull();
  });

  test("an address with another look keeps whose photos they are, and forgets the place and the open photo", () => {
    const at = "https://pixelroll.test/orgs/home/photos?library=lib_1&photo=ast_1&at=2023-01";
    expect(lookAddress(at, { reach: "months" })).toBe("/orgs/home/photos?library=lib_1&view=months");
    expect(lookAddress(at, { only: ["videos", "favourites"] })).toBe("/orgs/home/photos?library=lib_1&only=favourites,videos");
    expect(lookAddress("https://pixelroll.test/orgs/home/photos?view=years&only=videos", { reach: "months", at: "2024" })).toBe("/orgs/home/photos?view=months&only=videos&at=2024");
    expect(lookAddress("https://pixelroll.test/orgs/home/photos?view=months&at=2024", { reach: "all" })).toBe("/orgs/home/photos");
  });

  test("words for the filters, and for when nothing is left", () => {
    expect([onlyWords([]), onlyWords(["videos", "favourites"])]).toEqual(["", "Favourites, Videos"]);
    expect([noneWords(["favourites"]), noneWords(["videos"]), noneWords(["favourites", "videos"])]).toEqual(["No favourites yet", "No videos yet", "No favourite videos yet"]);
  });

  test("a year has all its months' photos, and the newest picture there is, whichever way they are sorted", () => {
    const months = [{ bucket: "2024-05", count: 2, coverAssetId: null }, { bucket: "2024-01", count: 3, coverAssetId: "a" }, { bucket: "2023-12", count: 1, coverAssetId: "b" }, { bucket: "2023-02", count: 1, coverAssetId: "c" }, { bucket: "2020-02", count: 1 }];
    const down = [{ id: "2024", count: 5, cover: "a" }, { id: "2023", count: 2, cover: "b" }, { id: "2020", count: 1, cover: null }];
    expect(yearsOf(months)).toEqual(down);
    expect(yearsOf([...months].reverse(), true)).toEqual([...down].reverse());
    expect(yearsOf([])).toEqual([]);
  });
});
