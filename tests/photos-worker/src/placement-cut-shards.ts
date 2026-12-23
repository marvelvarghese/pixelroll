import type { StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { data } from "./hub-world";
import type { CutWorld } from "./placement-cuts";
import { placementWorld } from "./placement-world";

async function world(buckets: number) {
  const w = await placementWorld();
  const cons = [];
  for (let i = 0; i < buckets; i++) cons.push(await w.bucket(`c${i}`, "primary"));
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "All", connectionIds: cons.map((c) => c.id) }));
  const policy = await data<StoragePolicy>(await w.call("/storage/policies", "POST", { name: "S", isDefault: true, rules: [{ match: { any: true }, copies: [], erasure: { pool: pool.id, k: 2, m: 1 } }] }));
  return { ...w, cons, pool, policy };
}

/** A photo that is about to be cut into three shards, after which its whole copies go. */
export async function cutting(): Promise<CutWorld> {
  const w = await world(3);
  return { ...w, ids: [await w.photo()] };
}
/** One that is kept as shards, on a connection that is being emptied. */
export async function emptying(): Promise<CutWorld> {
  const w = await world(4);
  const ids = [await w.photo()];
  await w.settle();
  const [on] = await w.rows<{ connection_id: string }>("SELECT connection_id FROM photos_shard");
  await w.call(`/storage/connections/${on!.connection_id}/drain`, "POST");
  return { ...w, ids };
}
/** One that is to be whole again. */
export async function joining(): Promise<CutWorld> {
  const w = await world(3);
  const ids = [await w.photo()];
  await w.settle();
  await w.call(`/storage/policies/${w.policy.id}`, "PATCH", { rules: [{ match: { any: true }, copies: [{ pool: w.pool.id, count: 1 }] }] });
  return { ...w, ids };
}

const files = (w: CutWorld) => w.cons.reduce((n, c) => n + w.on(c.label).length, 0);
export const sharded = async (w: CutWorld): Promise<string | null> => {
  const rows = await w.rows<{ shard_index: number; state: string }>("SELECT shard_index, state FROM photos_shard ORDER BY shard_index");
  if (rows.map((r) => `${r.shard_index}${r.state}`).join() !== "0ok,1ok,2ok") return JSON.stringify(rows);
  if ((await w.copies(w.ids[0]!)).length || files(w) !== 3) return `${files(w)} files`;
  if ((await w.state(w.ids[0]!)) !== "ok") return "its state is not ok";
  return (await w.vouched()).get(w.ids[0]!) === 1 ? null : "its shards are not right";
};
export const whole = async (w: CutWorld): Promise<string | null> => {
  if ((await w.copies(w.ids[0]!)).length !== 1 || files(w) !== 1) return `${files(w)} files`;
  if ((await w.rows("SELECT * FROM photos_shard")).length + (await w.rows("SELECT * FROM photos_erasure")).length) return "rows of its shards are left";
  return (await w.vouched()).get(w.ids[0]!) === 1 ? null : "it is not the photo";
};
