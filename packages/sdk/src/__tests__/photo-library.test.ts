import { describe, expect, it } from "vitest";
import { PixelRoll } from "../index.js";

const P = "/v1/organizations/org_1/photos";

describe("a person's library", () => {
  it("asks for each thing where the API has it", async () => {
    const sent: string[] = [];
    const headers: Headers[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const u = new URL(url);
      sent.push(`${init.method} ${u.pathname}${u.search}${typeof init.body === "string" ? ` ${init.body}` : ""}`);
      headers.push(new Headers(init.headers));
      return Response.json({ data: {}, meta: { requestId: "r", cursor: null } });
    }) as unknown as typeof fetch;
    const pr = new PixelRoll({ baseUrl: "https://api.test", auth: { kind: "bearer", token: "tok" }, fetch: fetchImpl });
    const l = pr.photoLibrary;
    const cases: [Promise<unknown>, string][] = [
      [l.update("org_1", ["a"], { visibility: "archive" }), `POST ${P}/assets:update {"assetIds":["a"],"visibility":"archive"}`],
      [l.replace("org_1", "a", new Blob(["x"], { type: "image/jpeg" }), "é.jpg"), `PUT ${P}/assets/a/original`],
      [l.savedEdit("org_1", "a"), `GET ${P}/assets/a/edit`],
      [l.saveEdit("org_1", "a", { version: 1, adjust: { warmth: 30 } }, new Blob(["x"], { type: "image/jpeg" }), 2), `PUT ${P}/assets/a/edit`],
      [l.undoEdit("org_1", "a", 3), `DELETE ${P}/assets/a/edit?revision=3`],
      [l.search("org_1", { query: "beach" }), `POST ${P}/search {"query":"beach"}`],
      [l.suggestions("org_1", "make", "ap"), `GET ${P}/search/suggestions?field=make&prefix=ap`],
      [l.statistics("org_1"), `GET ${P}/statistics`],
      [l.markers("org_1", { box: [-20, 30, 0, 45], favourite: true }), `GET ${P}/map/markers?box=-20%2C30%2C0%2C45&favourite=true`],
      [l.clusters("org_1", 3), `GET ${P}/map/clusters?zoom=3`],
      [l.places("org_1", "NP"), `GET ${P}/places?country=NP`],
      [l.folder("org_1", "lib_1", "Trips/Nepal"), `GET ${P}/libraries/lib_1/folders?path=Trips%2FNepal`],
      [l.tags("org_1"), `GET ${P}/tags`],
      [l.createTag("org_1", { name: "Trips" }), `POST ${P}/tags {"name":"Trips"}`],
      [l.updateTag("org_1", "t", { color: null }), `PATCH ${P}/tags/t {"color":null}`],
      [l.deleteTag("org_1", "t"), `DELETE ${P}/tags/t`],
      [l.assignTags("org_1", ["t"], ["a"]), `POST ${P}/tags:assign {"tagIds":["t"],"assetIds":["a"]}`],
      [l.unassignTags("org_1", ["t"], ["a"]), `POST ${P}/tags:unassign {"tagIds":["t"],"assetIds":["a"]}`],
      [l.stacks("org_1"), `GET ${P}/stacks`],
      [l.stack("org_1", "s"), `GET ${P}/stacks/s`],
      [l.createStack("org_1", ["a", "b"], "b"), `POST ${P}/stacks {"assetIds":["a","b"],"primaryAssetId":"b"}`],
      [l.setPrimary("org_1", "s", "a"), `PATCH ${P}/stacks/s {"primaryAssetId":"a"}`],
      [l.deleteStack("org_1", "s"), `DELETE ${P}/stacks/s`],
      [l.unstack("org_1", ["a"]), `POST ${P}/stacks:remove {"assetIds":["a"]}`],
      [l.memories("org_1", "2024-05-03"), `GET ${P}/memories?date=2024-05-03`],
      [l.savedMemories("org_1"), `GET ${P}/memories:saved`],
      [l.updateMemory("org_1", "2020-05-03", { hidden: true }), `PATCH ${P}/memories/2020-05-03 {"hidden":true}`],
      [l.trash("org_1", ["a"]), `POST ${P}/assets:trash {"assetIds":["a"]}`],
      [l.restore("org_1", ["a"]), `POST ${P}/assets:restore {"assetIds":["a"]}`],
      [l.deleteForever("org_1", ["a"]), `POST ${P}/assets:delete {"assetIds":["a"]}`],
      [l.deleteForever("org_1", ["a"], { deleteFilesNow: true }), `POST ${P}/assets:delete {"assetIds":["a"],"deleteFilesNow":true}`],
      [l.trashed("org_1"), `GET ${P}/trash`],
      [l.emptyTrash("org_1"), `POST ${P}/trash:empty`],
      [l.emptyTrash("org_1", { deleteFilesNow: true }), `POST ${P}/trash:empty {"deleteFilesNow":true}`],
      [l.restoreTrash("org_1"), `POST ${P}/trash:restore`],
      [l.planDownload("org_1", { albumId: "b" }), `POST ${P}/downloads:plan {"albumId":"b"}`],
      [l.downloadArchive("org_1", ["a"], "Trip"), `POST ${P}/downloads:archive {"assetIds":["a"],"name":"Trip"}`],
      [l.changes("org_1", { since: "now" }), `GET ${P}/changes?since=now`],
      [l.changes("org_1", { device: "cli", limit: 5 }), `GET ${P}/changes?device=cli&limit=5`],
      [l.ackChanges("org_1", "cli", "9"), `POST ${P}/changes:ack {"device":"cli","cursor":"9"}`],
      [pr.sharedLinks.archives("KEY"), "GET /v1/public/photos/shares/KEY/archives"],
      [pr.photos.timeline("org_1", { tag: "Trips", collapseStacks: true }), `GET ${P}/timeline/buckets?tag=Trips&stacks=collapse`],
      [pr.photos.timeline("org_1", { kind: "video", covers: true }), `GET ${P}/timeline/buckets?kind=video&covers=true`],
      [pr.photos.timelineBucket("org_1", "2023-05", { kind: "image", order: "asc" }), `GET ${P}/timeline/buckets/2023-05?kind=image&order=asc`],
      [pr.photos.upload("org_1", "lib_1", new Blob(["x"]), { folder: "Été/2023" }), `POST ${P}/libraries/lib_1/assets`],
    ];
    await Promise.all(cases.map(([p]) => p));
    expect([...sent].sort()).toEqual(cases.map(([, s]) => s).sort());
    expect(headers.map((h) => h.get("x-pixelroll-folder")).filter(Boolean)).toEqual(["%C3%89t%C3%A9%2F2023"]);
    expect(headers.filter((h) => h.has("x-pixelroll-edit")).map((h) => [h.get("x-pixelroll-edit-revision"), JSON.parse(Buffer.from(h.get("x-pixelroll-edit")!, "base64url").toString())])).toEqual([["2", { version: 1, adjust: { warmth: 30 } }]]);
    expect(pr.sharedLinks.archivePath("KEY", 2, "p")).toBe("/v1/public/photos/shares/KEY/archives/2?ticket=p");
  });
});
