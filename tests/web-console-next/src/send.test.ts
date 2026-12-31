import type { PhotoAsset } from "@saas/contracts/photos";
import { actsFor, fits, type Who } from "@web-console-next/components/photos/photo-rules";
import { canTake, fileOf, hasDrawer, MOST_BYTES, named, readyText, tooMuch } from "@web-console-next/components/photos/send";

const takes = (re: RegExp) => ({ share: async () => undefined, canShare: ({ files }: { files: File[] }) => files.every((f) => re.test(f.type)) });
const blob = (type: string) => new Blob(["x"], { type });

describe("handing photos to the device's own drawer", () => {
  test("only a browser that takes files has one", () => {
    expect(hasDrawer(takes(/jpeg/))).toBe(true);
    expect(hasDrawer(takes(/pdf/))).toBe(false);
    expect(hasDrawer({ share: async () => undefined })).toBe(false);
    expect(hasDrawer({ canShare: () => true })).toBe(false);
    expect(canTake([], { share: async () => undefined, canShare: () => { throw new TypeError("no"); } })).toBe(false);
  });

  test("the file itself where the browser takes it, or else the picture made of it, and never a video as a picture", async () => {
    const asked: string[] = [];
    const read = (type: string, name: string) => async (part: "original" | "preview") => {
      asked.push(part);
      return { blob: blob(part === "original" ? type : "image/webp"), name };
    };
    const can = (f: File[]) => canTake(f, takes(/jpeg|webp/));
    const jpeg = await fileOf(read("image/jpeg", "IMG_1.jpg"), true, can);
    expect([jpeg?.file.name, jpeg?.file.type, jpeg?.made]).toEqual(["IMG_1.jpg", "image/jpeg", false]);
    expect(asked).toEqual(["original"]);
    const heic = await fileOf(read("image/heic", "IMG.2.HEIC"), true, can);
    expect([heic?.file.name, heic?.file.type, heic?.made]).toEqual(["IMG.2.webp", "image/webp", true]);
    expect(await fileOf(read("video/quicktime", "MOV.mov"), false, can)).toBeNull();
  });

  test("too many or too large is said in words", () => {
    const of = (n: number, sizeBytes: number) => Array.from({ length: n }, () => ({ sizeBytes }));
    expect(tooMuch(of(10, 1000))).toBeNull();
    expect(tooMuch(of(11, 1))).toMatch(/10 photos at a time, and these are 11/);
    expect(tooMuch(of(1, MOST_BYTES + 1))).toMatch(/and this is/);
    const got = (made: boolean) => ({ file: new File([], "a"), made });
    expect(readyText([got(false)], 0)).toBeNull();
    expect(readyText([got(true)], 0)).toBe("It goes as a picture in a common format.");
    expect(readyText([got(true), got(false)], 2)).toBe("1 photo of these goes as a picture in a common format. 2 files are left out: this browser cannot hand them over.");
    expect([named("a.b.heic", "image/jpeg"), named("photo", "image/webp")]).toEqual(["a.b.jpg", "photo.webp"]);
  });

  test("Share is offered where there is a drawer, with the link behind it; elsewhere it is the link, as before", () => {
    const who: Who = { userId: "usr_1", libraries: [{ id: "lib_1", role: "owner" }] };
    const photo = { id: "ast_1", ownerId: "usr_1", libraryId: "lib_1", trashedAt: null, visibility: "timeline", favourite: false, stack: null } as unknown as PhotoAsset;
    expect(actsFor("all", [photo], who).first).toContain("share");
    expect(actsFor("all", [photo], who).rest).not.toContain("send");
    const now = actsFor("all", [photo], who, []);
    expect(now.first).toContain("send");
    expect(now.first).not.toContain("share");
    expect(now.rest[0]).toBe("share");
    expect(fits("send", { ...photo, visibility: "locked" }, who)).toBe(false);
  });
});
