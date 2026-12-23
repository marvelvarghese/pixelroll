import type { StorageConnection } from "@saas/contracts/photos";
import type { StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { agentWorld } from "./agent-world";
import { data, pass, restoreGlobals } from "./hub-world";
import { placementWorld } from "./placement-world";

// What the keeper does with other connections while a computer at home has been
// away for longer than its days (PXG-5): its copy is neither lost nor relied on.

const HOUR = 3_600_000;
const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

async function setup(withHome: boolean) {
  const w = await agentWorld(await placementWorld());
  const r2 = await w.bucket("r2", "primary");
  const a = await w.atHome();
  const home = withHome ? await data<StorageConnection>(await w.call("/storage/connections", "POST", { provider: "home-agent", agentId: a.agentId, folder: "nas", label: "Cellar", role: "backup" }, "usr_owner")) : null;
  const id = await w.photo();
  await w.run();
  await w.settle();
  const days = async (n: number) => {
    for (let h = 0; h < n * 24; h += 6) {
      pass(6 * HOUR);
      await w.governors.ring();
      await w.settle();
    }
  };
  if (home) {
    await a.end.leaves();
    await days(10);
  }
  return { w, r2, home, id, days };
}

it.each([false, true])("a bucket can be emptied, thumbnails too; a home copy away: %s", async (h) => {
  const { w, r2, days } = await setup(h);
  await w.bucket("n2", "primary");
  await w.bucket("b2", h ? "spare" : "backup");
  await w.settle();
  expect((await w.call(`/storage/connections/${r2.id}/drain`, "POST")).status).toBeLessThan(300);
  await days(3);
  expect(await w.rows("SELECT id FROM photos_replica WHERE connection_id = ?", r2.id)).toEqual([]);
});

it.each([false, true])("the one copy that is relied on is read before another goes; a home copy away: %s", async (h) => {
  const { w, r2, home, id } = await setup(h);
  if (home) {
    await w.patch(home, { role: "spare" });
    await w.settle();
  }
  const n = await w.bucket("n2", "primary");
  await w.settle();
  expect((await w.call(`/storage/connections/${r2.id}/drain`, "POST")).status).toBeLessThan(300);
  // The new copy is spoilt, and its provider does not notice.
  let spoilt = false;
  for (let i = 0; i < 60; i++) {
    const c = (await w.copies(id)).find((x) => x.connection_id === n.id && x.state === "ok");
    if (c && !spoilt) {
      const o = w.buckets.get("n2.test")!.objects.get(c.path)!;
      const b = new Uint8Array(o.body);
      b[0]! ^= 1;
      o.body = b;
      spoilt = true;
    }
    await w.keepers.ring();
    if (!spoilt || i > 40) await w.transfers.ring();
    if (spoilt && i < 40 && w.originals("r2").length === 0) break;
  }
  expect(spoilt).toBe(true);
  expect(w.originals("r2")).toHaveLength(1);
});

it.each([false, true])("shards are read before the last whole copy that is relied on goes; a home copy away: %s", async (h) => {
  const { w, r2, id } = await setup(h);
  const cons = [r2];
  for (const n of ["n1", "n2"]) cons.push(await w.bucket(n, "spare"));
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
  await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] });
  // Every shard that is written to n1 rots at once, and its provider does not know.
  const rotten = new Set<string>();
  w.hook.after = () => {
    for (const [k, o] of w.buckets.get("n1.test")!.objects) if (k.includes("/shards/") && !rotten.has(k)) (rotten.add(k), (o.body = o.body.map((b, i) => (i === 127 ? b ^ 1 : b))));
  };
  await w.settleFor(2);
  expect(rotten.size).toBeGreaterThan(0);
  expect((await w.copies(id)).filter((c) => c.connection_id === r2.id)).toHaveLength(1);
  // Once they are what they should be, it goes.
  w.hook.after = undefined;
  await w.settleFor(30);
  expect((await w.copies(id)).filter((c) => c.connection_id === r2.id)).toEqual([]);
});

describe("two connections in one folder", () => {
  // Through two computers, neither folder with an id. A person said that they are two places, rightly or not.
  it.each(["pixelroll", "elsewhere"])("emptying one leaves the file that the other has; the second one's place: %s", async (rootPath) => {
    const w = await agentWorld(await placementWorld());
    const r2 = await w.bucket("r2", "primary");
    const add = async (agentId: string, label: string, more: object) => data<StorageConnection>(await w.call("/storage/connections", "POST", { provider: "home-agent", agentId, folder: "nas", label, role: "backup", ...more }, "usr_owner"));
    const a = await w.atHome("PC");
    const one = await add(a.agentId, "One", { rootPath: "pixelroll" });
    await a.end.leaves();
    const b = await w.atHome("Laptop", {}, a.home.files);
    const two = await add(b.agentId, "Two", { rootPath, separate: true });
    await a.comes();
    // A copy on each; for the emptying, none on the second.
    const only = async (c: StorageConnection) => ({ pool: (await data<StoragePool>(await w.call("/storage/pools", "POST", { name: c.label, connectionIds: [c.id] }))).id, count: 1 });
    const each = [await only(r2), await only(one), await only(two)];
    const rule = await data<StoragePolicy>(await w.call("/storage/policies", "POST", { name: "Each", isDefault: true, rules: [{ match: { any: true }, copies: each }] }));
    const hours = async (n: number) => {
      for (let i = 0; i < n; i++) {
        pass(HOUR);
        // They were heard all the while.
        for (const h of [a, b]) await h.comes();
        await w.governors.ring();
        await w.settle();
      }
    };
    await hours(2);
    const id = await w.photo();
    await w.run();
    await hours(4);
    const at = async (c: StorageConnection) => (await w.copies(id)).filter((x) => x.connection_id === c.id);
    const [[first], [second]] = [await at(one), await at(two)];
    expect([first!.state, second!.state]).toEqual(["ok", "ok"]);
    // By one path, it is one file.
    expect(first!.path === second!.path).toBe(rootPath === "pixelroll");
    expect((await w.call(`/storage/policies/${rule.id}`, "PATCH", { rules: [{ match: { any: true }, copies: each.slice(0, 2) }] })).status).toBe(200);
    expect((await w.call(`/storage/connections/${two.id}/drain`, "POST")).status).toBeLessThan(300);
    await hours(48);
    expect(await at(two)).toEqual([]);
    expect(await at(one)).toEqual([first]);
    expect(a.home.files.has(first!.path)).toBe(true);
    expect(await (await w.internal(`/v1/internal/tenants/${w.tenantId}/connections/${one.id}/objects?path=${encodeURIComponent(first!.path)}`)).text()).toMatch(/^photo number/);
    if (rootPath === "elsewhere") expect(a.home.files.has(second!.path)).toBe(false);
  });
});
