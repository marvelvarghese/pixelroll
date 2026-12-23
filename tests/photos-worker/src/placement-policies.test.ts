import type { StorageConnection } from "@saas/contracts/photos";
import type { PolicyDryRun, StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { data, errorCode, ORG, OTHER_ORG, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

afterEach(restoreGlobals);

const two = async () => {
  const w = await placementWorld();
  const [r2, nas, gd] = [await w.bucket("r2", "primary"), await w.bucket("nas", "spare"), await w.bucket("gd", "spare")];
  const pool = async (name: string, ...cons: StorageConnection[]) => data<StoragePool>(await w.call("/storage/pools", "POST", { name, connectionIds: cons.map((c) => c.id) }));
  const policy = async (rules: unknown, over: Record<string, unknown> = {}) => data<StoragePolicy>(await w.call("/storage/policies", "POST", { name: "P", rules, ...over }));
  return { ...w, r2, nas, gd, pool, policy };
};
const any = (...copies: [StoragePool, number][]) => [{ match: { any: true }, copies: copies.map(([p, count]) => ({ pool: p.id, count })) }];

describe("pools", () => {
  it("are made, changed and removed, and refuse what is not theirs", async () => {
    const w = await two();
    const p = await w.pool("Own", w.r2, w.nas);
    expect(p).toMatchObject({ id: expect.stringMatching(/^pol_/), name: "Own", strategy: "rendezvous" });
    expect(p.connectionIds.sort()).toEqual([w.r2.id, w.nas.id].sort());
    expect(await data(await w.call(`/storage/pools/${p.id}`, "PATCH", { strategy: "balance", connectionIds: [w.nas.id, w.nas.id] }))).toMatchObject({ strategy: "balance", name: "Own", connectionIds: [w.nas.id] });
    expect(await data<StoragePool[]>(await w.call("/storage/pools"))).toHaveLength(1);
    for (const body of [{}, { name: "x", connectionIds: [] }, { name: "", connectionIds: [w.r2.id] }, { name: "x", connectionIds: ["con_00000000000000000000000000"] }, { name: "x", strategy: "luck", connectionIds: [w.r2.id] }]) expect((await w.call("/storage/pools", "POST", body)).status).toBe(400);
    expect((await w.call(`/storage/pools/${p.id}`, "DELETE")).status).toBe(200);
    expect((await w.call(`/storage/pools/${p.id}`)).status).toBe(404);
  });

  it("are for owners and admins to change, for members to read, and nothing to other workspaces", async () => {
    const w = await two();
    const p = await w.pool("Own", w.r2);
    const pl = await w.policy(any([p, 1]));
    for (const [path, method] of [["/storage/pools", "POST"], [`/storage/pools/${p.id}`, "PATCH"], [`/storage/pools/${p.id}`, "DELETE"], ["/storage/policies", "POST"], [`/storage/policies/${pl.id}`, "PATCH"], [`/storage/policies/${pl.id}`, "DELETE"]] as const) {
      expect(await errorCode(await w.call(path, method, {}, "usr_viewer"))).toEqual([403, "forbidden"]);
      expect((await w.call(path, method, {}, "usr_stranger")).status).toBe(404);
    }
    expect((await w.call("/storage/pools", "GET", undefined, "usr_viewer")).status).toBe(200);
    expect((await w.call(`/storage/policies/${pl.id}`, "GET", undefined, "usr_viewer")).status).toBe(200);
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    expect(await data(await w.call("/storage/pools", "GET", undefined, "usr_owner", OTHER_ORG))).toEqual([]);
    for (const path of [`/storage/pools/${p.id}`, `/storage/policies/${pl.id}`]) expect((await w.call(path, "GET", undefined, "usr_owner", OTHER_ORG)).status).toBe(404);
    expect((await w.call("/storage/pools", "POST", { name: "x", connectionIds: [w.r2.id] }, "usr_owner", OTHER_ORG)).status).toBe(400);
    expect((await w.call("/storage/policies", "POST", { name: "x", rules: any([p, 1]) }, "usr_owner", OTHER_ORG)).status).toBe(400);
  });

  it("cannot be removed while a policy names them, and lose a connection that is removed", async () => {
    const w = await two();
    const p = await w.pool("Own", w.r2, w.nas);
    await w.policy(any([p, 1]));
    expect(await errorCode(await w.call(`/storage/pools/${p.id}`, "DELETE"))).toEqual([409, "pool_in_use"]);
    expect((await w.call(`/storage/connections/${w.nas.id}`, "DELETE")).status).toBe(200);
    expect((await data<StoragePool>(await w.call(`/storage/pools/${p.id}`))).connectionIds).toEqual([w.r2.id]);
  });
});

describe("policies", () => {
  it("say where a rule is wrong, and what is probably not meant", async () => {
    const w = await two();
    const p = await w.pool("Own", w.r2);
    const bad = await w.call("/storage/policies", "POST", { name: "P", rules: [{ match: { any: true }, copies: [{ pool: p.id, count: 0 }] }, { match: {}, copies: [] }] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string; details: { problems: { at: string }[] } } }).error).toMatchObject({ code: "policy_invalid", details: { problems: [{ at: "rules[0].copies[0].count" }, { at: "rules[1].match" }, { at: "rules[1].copies" }] } });
    expect((await w.policy(any([p, 1]))).warnings).toEqual([{ at: "rules[0].copies", problem: "one copy is not a backup" }]);
  });

  it("go up a version with each change, and are not written over by someone who read an older one", async () => {
    const w = await two();
    const p = await w.pool("Own", w.r2);
    const made = await w.policy(any([p, 1]));
    expect(made).toMatchObject({ version: 1, isDefault: false });
    expect(await data(await w.call(`/storage/policies/${made.id}`, "PATCH", { name: "Q", version: 1 }))).toMatchObject({ version: 2, name: "Q", rules: made.rules });
    expect(await errorCode(await w.call(`/storage/policies/${made.id}`, "PATCH", { name: "R", version: 1 }))).toEqual([409, "conflict"]);
    expect((await w.events()).filter((e) => e.type === "storage.policy.updated")).toHaveLength(2);
  });

  it("send photos where they say from the first upload, and the default holds for libraries without their own", async () => {
    const w = await two();
    const [own, google] = [await w.pool("Own", w.nas), await w.pool("Google", w.gd)];
    const policy = await w.policy([{ match: { favourite: true }, copies: [{ pool: own.id, count: 1 }, { pool: google.id, count: 1 }] }, { match: { mime: "image/png" }, copies: [{ pool: google.id, count: 1 }] }], { isDefault: true });
    expect(policy.isDefault).toBe(true);
    const at = async (id: string) => (await w.copies(id)).map((c) => c.connection_id).sort();
    expect(await at(await w.photo({ "x-pixelroll-favourite": "true" }))).toEqual([w.nas.id, w.gd.id].sort());
    expect(await at(await w.add(new TextEncoder().encode("a png"), "image/png"))).toEqual([w.gd.id]);
    // No rule for this one: by role.
    expect(await at(await w.photo())).toEqual([w.r2.id]);

    const mine = await w.policy(any([own, 1]));
    expect(await w.json(`/libraries/${w.libraryId}`, { method: "PATCH", body: JSON.stringify({ policyId: mine.id, name: "Ours" }) })).toMatchObject({ policyId: mine.id, name: "Ours" });
    expect(await at(await w.photo())).toEqual([w.nas.id]);
    for (const id of [policy.id, mine.id]) expect(await errorCode(await w.call(`/storage/policies/${id}`, "DELETE"))).toEqual([409, "policy_in_use"]);
    await w.json(`/libraries/${w.libraryId}`, { method: "PATCH", body: JSON.stringify({ policyId: null }) });
    expect((await w.call(`/storage/policies/${mine.id}`, "DELETE")).status).toBe(200);
  });

  it("go up a version when one becomes the default or is so no more, so that nobody undoes it unseen", async () => {
    const w = await two();
    const p = await w.pool("Own", w.r2);
    const [one, other] = [await w.policy(any([p, 1])), await w.policy(any([p, 1]))];
    const set = (id: string, body: Record<string, unknown>) => w.call(`/storage/policies/${id}`, "PATCH", body);
    const now = async (id: string) => data<StoragePolicy>(await w.call(`/storage/policies/${id}`));
    expect(await data(await set(one.id, { isDefault: true, version: 1 }))).toMatchObject({ version: 2, isDefault: true, rules: one.rules });
    // Somebody who still has it open as it was.
    expect(await errorCode(await set(one.id, { isDefault: false, version: 1 }))).toEqual([409, "conflict"]);
    expect(await now(one.id)).toMatchObject({ version: 2, isDefault: true });
    // Said again, nothing changes.
    expect(await data(await set(one.id, { isDefault: true, version: 2 }))).toMatchObject({ version: 2 });
    // Another takes its place: that changes both.
    expect(await data(await set(other.id, { isDefault: true, version: 1 }))).toMatchObject({ version: 2, isDefault: true });
    expect(await now(one.id)).toMatchObject({ version: 3, isDefault: false });
    expect(await errorCode(await set(one.id, { isDefault: true, version: 2 }))).toEqual([409, "conflict"]);
    await w.call("/storage/policies", "POST", { name: "New", isDefault: true, rules: any([p, 1]) });
    expect(await now(other.id)).toMatchObject({ version: 3, isDefault: false });
  });

  it("are chosen for a library by its owner alone", async () => {
    const w = await two();
    const policy = await w.policy(any([await w.pool("Own", w.nas), 1]));
    await w.share("usr_admin");
    const set = (actor: string, body: unknown = { policyId: policy.id }, org = ORG) => w.photos(`/libraries/${w.libraryId}`, { method: "PATCH", body: JSON.stringify(body), actor, org });
    expect((await set("usr_admin")).status).toBe(403);
    expect((await set("usr_viewer")).status).toBe(404);
    for (const body of [{}, { name: " " }, { policyId: "plc_00000000000000000000000000" }, { policyId: 5 }]) expect((await set("usr_owner", body)).status).toBe(400);
    expect((await set("usr_owner")).status).toBe(200);
  });
});

describe("a dry run", () => {
  it("lists where the newest photos would go, keeps copies apart, and moves nothing", async () => {
    const w = await two();
    const google = { failureDomain: { provider: "google" } };
    await w.patch(w.nas, google);
    await w.patch(w.gd, google);
    const all = await w.pool("All", w.r2, w.nas, w.gd);
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push(await w.photo());
    await w.settle();
    const before = await w.rows("SELECT * FROM photos_replica ORDER BY id");
    const policy = await w.policy(any([all, 2]));
    const run = await data<PolicyDryRun>(await w.call(`/storage/policies/${policy.id}:dry-run`, "POST", {}));
    expect(run.assets.map((a) => a.assetId).sort()).toEqual([...ids].sort());
    // `spread: provider`: never both on Google while there is another.
    for (const a of run.assets) expect(a).toMatchObject({ rule: 0, wanted: 2, underReplicated: false, targets: expect.arrayContaining([w.r2.id]) });
    expect(run.assets.some((a) => a.sharedDomain)).toBe(false);
    expect(run.byConnection[w.r2.id]).toBe(12);
    const other = await data<PolicyDryRun>(await w.call(`/storage/policies/${policy.id}:dry-run`, "POST", { rules: any([all, 3]), sample: 5 }));
    expect(other.assets).toHaveLength(5);
    expect(other.assets.every((a) => a.targets.length === 3 && a.sharedDomain)).toBe(true);
    expect(await w.rows("SELECT * FROM photos_replica ORDER BY id")).toEqual(before);
  });

  it("shows someone who runs the storage nothing of libraries they are not in", async () => {
    const w = await two();
    const policy = await w.policy(any([await w.pool("All", w.r2), 1]));
    await w.photo();
    const run = (body: unknown = {}) => w.call(`/storage/policies/${policy.id}:dry-run`, "POST", body, "usr_admin");
    expect((await data<PolicyDryRun>(await run())).assets).toEqual([]);
    expect(await errorCode(await run({ libraryId: w.libraryId }))).toEqual([404, "not_found"]);
    await w.share("usr_admin");
    expect((await data<PolicyDryRun>(await run({ libraryId: w.libraryId }))).assets).toHaveLength(1);
    expect((await run({ sample: 101 })).status).toBe(400);
    expect(await errorCode(await run({ rules: [] }))).toEqual([400, "policy_invalid"]);
  });

  it("takes a whole proposed world, with no connection needed", async () => {
    const w = await placementWorld();
    const res = await w.call("/storage/placement:dry-run", "POST", {
      assets: [{ id: "a", sizeBytes: 5, favourite: true }, { id: "b", sizeBytes: 5, kind: "raw", mime: "image/x-sony-arw" }],
      connections: [{ id: "g1", role: "primary", failureDomain: { provider: "google" } }, { id: "g2", role: "primary", failureDomain: { provider: "google" } }, { id: "nas", role: "primary", failureDomain: { provider: "nas" } }],
      pools: [{ id: "all", members: ["g1", "g2", "nas"] }, { id: "nas", members: ["nas"] }],
      rules: [{ match: { kind: "raw" }, copies: [{ pool: "nas", count: 1 }] }, { match: { favourite: true }, copies: [{ pool: "all", count: 2 }], spread: "provider" }],
    });
    const { plans } = await data<{ plans: { targets: string[]; rule: number }[] }>(res);
    expect(plans[0]).toMatchObject({ rule: 1, targets: expect.arrayContaining(["nas"]) });
    expect(plans[1]).toMatchObject({ rule: 0, targets: ["nas"] });
  });
});
