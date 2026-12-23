import { describe, expect, it } from "vitest";
import { PixelRoll } from "../index.js";

function client() {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => (calls.push({ url: new URL(url), init }), Response.json({ data: { accepted: true, pass: "p" }, meta: { requestId: "r", cursor: null } }))) as unknown as typeof fetch;
  const pr = new PixelRoll({ baseUrl: "https://api.test", auth: { kind: "bearer", token: "tok" }, fetch: fetchImpl });
  const sent = () => calls.map((c) => `${c.init.method} ${c.url.pathname}${c.url.search}${typeof c.init.body === "string" ? ` ${c.init.body}` : ""}`);
  return { pr, calls, sent };
}
const P = "/v1/organizations/org_1/photos";

describe("sharing", () => {
  it("albums, their people and what they say", async () => {
    const { pr, sent } = client();
    await pr.albums.list("org_1", { assetId: "ast_1" });
    await pr.albums.create("org_1", { name: "Trip", assetIds: ["ast_1"] });
    await pr.albums.update("org_1", "alb_1", { coverAssetId: null });
    await pr.albums.assets("org_1", "alb_1", "1.ast_1");
    await pr.albums.addAssets("org_1", "alb_1", ["ast_2"]);
    await pr.albums.removeAssets("org_1", "alb_1", ["ast_2"]);
    await pr.albums.setMember("org_1", "alb_1", "usr_2", "viewer");
    await pr.albums.removeMember("org_1", "alb_1", "usr_2");
    await pr.albums.comment("org_1", "alb_1", "Nice", "ast_1");
    await pr.albums.like("org_1", "alb_1");
    await pr.albums.activities("org_1", "alb_1", { kind: "like" });
    await pr.albums.activityCounts("org_1", "alb_1");
    await pr.albums.removeActivity("org_1", "alb_1", "act_1");
    await pr.albums.remove("org_1", "alb_1");
    expect(sent()).toEqual([
      `GET ${P}/albums?asset=ast_1`, `POST ${P}/albums {"name":"Trip","assetIds":["ast_1"]}`, `PATCH ${P}/albums/alb_1 {"coverAssetId":null}`, `GET ${P}/albums/alb_1/assets?cursor=1.ast_1`,
      `POST ${P}/albums/alb_1/assets {"assetIds":["ast_2"]}`, `POST ${P}/albums/alb_1/assets:remove {"assetIds":["ast_2"]}`, `PUT ${P}/albums/alb_1/members/usr_2 {"role":"viewer"}`, `DELETE ${P}/albums/alb_1/members/usr_2`,
      `POST ${P}/albums/alb_1/activities {"kind":"comment","text":"Nice","assetId":"ast_1"}`, `POST ${P}/albums/alb_1/activities {"kind":"like"}`, `GET ${P}/albums/alb_1/activities?kind=like`,
      `GET ${P}/albums/alb_1/activities:count`, `DELETE ${P}/albums/alb_1/activities/act_1`, `DELETE ${P}/albums/alb_1`,
    ]);
  });

  it("partners, libraries' members and a timeline across them", async () => {
    const { pr, sent } = client();
    await pr.partners.add("org_1", "usr_2");
    await pr.partners.setInTimeline("org_1", "usr_2", true);
    await pr.photos.setLibraryMember("org_1", "lib_1", "usr_2", "editor");
    await pr.photos.timeline("org_1", { partners: true });
    await pr.photos.timelineBucket("org_1", "2023-05", { ownerId: "usr_2" }, "1.ast_1");
    expect(sent()).toEqual([
      `PUT ${P}/partners/usr_2`, `PATCH ${P}/partners/usr_2 {"inTimeline":true}`, `PUT ${P}/libraries/lib_1/members/usr_2 {"role":"editor"}`,
      `GET ${P}/timeline/buckets?partners=true`, `GET ${P}/timeline/buckets/2023-05?owner=usr_2&cursor=1.ast_1`,
    ]);
  });

  it("a visitor's pass goes in a header, and in an address there is only a ticket for one file", async () => {
    const { pr, calls, sent } = client();
    await pr.sharedLinks.create("org_1", { albumId: "alb_1", password: "tiger" });
    await pr.sharedLinks.renew("org_1", "shl_1");
    await pr.sharedLinks.unlock("KEY", "tiger");
    await pr.sharedLinks.open("KEY", "p1");
    await pr.sharedLinks.openAssets("KEY", { cursor: "1.ast_1", pass: "p1" });
    await pr.sharedLinks.contribute("KEY", new Blob(["x"], { type: "image/jpeg" }), { filename: "é.jpg", pass: "p1" });
    await pr.sharedLinks.tickets("KEY", { files: [{ assetId: "ast_1", part: "playback" }], archives: [1] }, "p1");
    expect(sent()).toEqual([
      `POST ${P}/shared-links {"albumId":"alb_1","password":"tiger"}`, `POST ${P}/shared-links/shl_1:renew`, `POST /v1/public/photos/shares/KEY:unlock {"password":"tiger"}`,
      "GET /v1/public/photos/shares/KEY", "GET /v1/public/photos/shares/KEY/assets?cursor=1.ast_1", "POST /v1/public/photos/shares/KEY/assets",
      `POST /v1/public/photos/shares/KEY:tickets {"files":[{"assetId":"ast_1","part":"playback"}],"archives":[1]}`,
    ]);
    expect(calls.slice(3).map((c) => new Headers(c.init.headers).get("x-share-pass"))).toEqual(["p1", "p1", "p1", "p1"]);
    expect(pr.sharedLinks.filePath("KEY", "ast_1", "playback", "t1")).toBe("/v1/public/photos/shares/KEY/assets/ast_1/playback?ticket=t1");
    expect(pr.sharedLinks.filePath("KEY", "ast_1", "playback", null)).toBe("/v1/public/photos/shares/KEY/assets/ast_1/playback");
  });
});
