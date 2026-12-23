import { describe, expect, it } from "vitest";
import { PixelRoll } from "../index.js";

describe("storage placement", () => {
  it("asks for what it says", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => (calls.push(`${init.method} ${new URL(url).pathname}${new URL(url).search}${typeof init.body === "string" ? ` ${init.body}` : ""}`), Response.json({ data: {}, meta: { requestId: "r", cursor: null } }))) as unknown as typeof fetch;
    const { storagePlacement: p, photos } = new PixelRoll({ baseUrl: "https://api.test", auth: { kind: "bearer", token: "tok" }, fetch: fetchImpl });
    const rules = [{ match: { any: true as const }, copies: [{ pool: "pol_1", count: 2 }] }];
    await p.pools("org_1");
    await p.createPool("org_1", { name: "Own", connectionIds: ["con_1"] });
    await p.updatePool("org_1", "pol_1", { strategy: "balance" });
    await p.deletePool("org_1", "pol_1");
    await p.policies("org_1");
    await p.policy("org_1", "plc_1");
    await p.createPolicy("org_1", { name: "Two", rules });
    await p.updatePolicy("org_1", "plc_1", { isDefault: true, version: 3 });
    await p.deletePolicy("org_1", "plc_1");
    await p.dryRun("org_1", "plc_1", { sample: 5 });
    await p.repairs("org_1", { reason: "lost", cursor: "5.ast_1" });
    await p.scrubs("org_1");
    await p.scrub("org_1", "scr_1");
    await p.startScrub("org_1", { connectionId: "con_1", read: true });
    await p.rebalances("org_1");
    await p.rebalance("org_1", { poolId: "pol_1" });
    await p.cancelRebalance("org_1", "rbl_1");
    await photos.updateLibrary("org_1", "lib_1", { policyId: "plc_1" });
    await photos.emptyConnectionTrash("org_1", "con_1");
    await photos.updateConnection("org_1", "con_1", { trashDays: 30 });
    const at = "/v1/organizations/org_1/storage";
    expect(calls).toEqual([
      `GET ${at}/pools`, `POST ${at}/pools {"name":"Own","connectionIds":["con_1"]}`, `PATCH ${at}/pools/pol_1 {"strategy":"balance"}`, `DELETE ${at}/pools/pol_1`,
      `GET ${at}/policies`, `GET ${at}/policies/plc_1`, `POST ${at}/policies {"name":"Two","rules":${JSON.stringify(rules)}}`, `PATCH ${at}/policies/plc_1 {"isDefault":true,"version":3}`, `DELETE ${at}/policies/plc_1`,
      `POST ${at}/policies/plc_1:dry-run {"sample":5}`, `GET ${at}/repairs?reason=lost&cursor=5.ast_1`, `GET ${at}/scrubs`, `GET ${at}/scrubs/scr_1`, `POST ${at}/scrubs {"connectionId":"con_1","read":true}`, `GET ${at}/rebalances`, `POST ${at}/rebalances {"poolId":"pol_1"}`, `POST ${at}/rebalances/rbl_1:cancel`, `PATCH /v1/organizations/org_1/photos/libraries/lib_1 {"policyId":"plc_1"}`,
      `POST ${at}/connections/con_1/trash:empty`, `PATCH ${at}/connections/con_1 {"trashDays":30}`,
    ]);
  });
});
