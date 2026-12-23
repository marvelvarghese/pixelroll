import type { StoragePool } from "@saas/contracts/placement";
import { data, restoreGlobals } from "./hub-world";
import { everyCut, type CutWorld } from "./placement-cuts";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

/** Two photos whose copies on `vault` are to be locked. */
async function locking(): Promise<CutWorld> {
  const w = await placementWorld();
  w.locks.add("vault");
  const cons = [await w.bucket("own", "primary"), await w.bucket("vault", "backup")];
  const ids = [await w.photo(), await w.photo()];
  await w.settle();
  const [a, b] = await Promise.all(cons.map(async (c) => (await data<StoragePool>(await w.call("/storage/pools", "POST", { name: c.label, connectionIds: [c.id] }))).id));
  await w.call("/storage/policies", "POST", { name: "V", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: a, count: 1 }, { pool: b, count: 1 }], lock: { pool: b, days: 30, mode: "governance" } }] });
  return { ...w, cons, ids };
}
/** The same, locked; and then a thief deleted one everywhere, and wrote over the other. */
async function robbed(): Promise<CutWorld> {
  const w = await locking();
  await w.settle();
  for (const [i, id] of w.ids.entries()) {
    for (const c of await w.copies(id)) {
      const { objects } = w.buckets.get(c.connection_id === w.cons[0]!.id ? "own.test" : "vault.test")!;
      if (i === 0 || c.connection_id === w.cons[0]!.id) objects.delete(c.path);
      else objects.set(c.path, { body: new TextEncoder().encode("pay me"), etag: "ransom", meta: {}, at: 0 });
      await w.rows("UPDATE photos_replica SET state = 'missing' WHERE id = ? RETURNING id", c.id);
    }
    await w.rows("INSERT INTO photos_repair (asset_id, tenant_id, library_id, risk, reason, updated_at) VALUES (?, ?, ?, 0, 'check', 0) RETURNING asset_id", id, w.tenantId, w.libraryId);
  }
  await w.call("/storage/scrubs", "POST", {});
  return w;
}
const locked = async (w: CutWorld): Promise<string | null> => {
  for (const id of w.ids) {
    const copy = (await w.copies(id)).find((c) => c.connection_id === w.cons[1]!.id);
    if (!copy) return `${id} has no copy to lock`;
    const [row] = await w.rows<{ locked_until: number | null }>("SELECT locked_until FROM photos_replica WHERE id = ?", copy.id);
    const top = w.buckets.get("vault.test")!.versions.get(copy.path)?.[0];
    if (!top?.lock || top.lock.until !== row!.locked_until) return `${id}: ${JSON.stringify([top?.lock, row])}`;
  }
  return [...(await w.vouched()).values()].every((n) => n === 2) ? null : "not two good copies each";
};

describe.each(["before", "after"] as const)("cut %s each step", (when) => {
  it("each photo's copy is locked, and its row says until when", async () => void expect(await everyCut(locking, when, 1, 1, locked)).toBeGreaterThan(15), 120_000);
});
it("what a thief took is brought back, all of it", async () => {
  const w = await robbed();
  await w.settleFor(9);
  expect(await locked(w)).toBeNull();
});
