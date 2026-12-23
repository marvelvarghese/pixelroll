import type { StorageConnectionDetail } from "@saas/contracts/photos";
import type { Rebalance, StoragePool } from "@saas/contracts/placement";
import { data } from "./hub-world";
import type { CutWorld } from "./placement-cuts";
import { placementWorld } from "./placement-world";

/** Two photos on a connection that is being emptied. */
export async function draining(): Promise<CutWorld> {
  const w = await placementWorld();
  const cons = [await w.bucket("a", "primary")];
  const ids = [await w.photo(), await w.photo()];
  await w.run();
  cons.push(await w.bucket("b", "primary"));
  await w.settle();
  await w.call(`/storage/connections/${cons[0]!.id}/drain`, "POST");
  return { ...w, cons, ids };
}
export const drained = async (w: CutWorld): Promise<string | null> => {
  const d = await data<StorageConnectionDetail>(await w.call(`/storage/connections/${w.cons[0]!.id}`));
  if (d.copies || d.drain?.left || !d.drain?.finishedAt) return JSON.stringify(d);
  if (w.on("a").length) return `a still holds ${w.on("a").join()}`;
  const said = (await w.events()).filter((e) => e.type === "storage.connection.drained").length;
  if (said > 1) return `said ${said} times that it is drained`;
  return [...(await w.vouched()).values()].every((n) => n === 1) ? null : "not one good copy each";
};

/** A rebalance that takes two photos to where the policy now wants them. */
export async function rebalancing(): Promise<CutWorld> {
  const w = await placementWorld();
  const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
  const ids = [await w.photo(), await w.photo()];
  await w.run();
  const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "Both", strategy: "priority_fill", connectionIds: cons.map((c) => c.id) }));
  await w.patch(cons[0]!, { priority: 1 });
  await w.patch(cons[1]!, { priority: 9 });
  await w.call("/storage/policies", "POST", { name: "One", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: pool.id, count: 1 }] }] });
  await w.settle();
  await w.call("/storage/rebalances", "POST", {});
  return { ...w, cons, ids };
}
export const rebalanced = async (w: CutWorld): Promise<string | null> => {
  const [job] = await data<Rebalance[]>(await w.call("/storage/rebalances"));
  if (job?.state !== "done") return JSON.stringify(job);
  return [...(await w.vouched()).values()].every((n) => n === 1) ? null : JSON.stringify([...(await w.vouched())]);
};
