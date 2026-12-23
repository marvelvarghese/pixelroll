import type { StorageConnection } from "@saas/contracts/photos";
import { closeDatabases } from "./d1-sqlite";
import { pass, restoreGlobals } from "./hub-world";
import { placementWorld, type PlacementWorld } from "./placement-world";

// What placement does, stopped at each request and database call in turn, once
// before it is done and once after it is done and before anybody hears of it.
// Whenever it stops, every photo has a good copy that a row names; started
// again, everything is finished. In several files so that they run side by side.

export interface CutWorld extends PlacementWorld {
  cons: StorageConnection[];
  ids: string[];
}
/** Names what is wrong once everything has come to rest; null when nothing is. */
type Check = (w: CutWorld) => Promise<string | null>;

async function cut(world: () => Promise<CutWorld>, n: number, when: "before" | "after", check: Check): Promise<boolean> {
  const w = await world();
  let calls = 0;
  let dead = false;
  const tick = () => {
    if (dead) throw new Error("the Worker is gone");
    if (++calls === n) {
      dead = true;
      throw new Error("the Worker is gone");
    }
  };
  const around = async <T>(work: () => Promise<T>): Promise<T> => {
    if (when === "before") tick();
    const out = await work();
    if (when === "after") tick();
    return out;
  };
  const dbs = ["DB_CONTROL", "DB_IDX_00"] as const;
  const real = dbs.map((k) => w.env[k] as D1Database);
  const watched = (db: D1Database): D1Database => {
    const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(s, {
        get: (t, k) => {
          const f = t[k as keyof D1PreparedStatement] as (...a: unknown[]) => unknown;
          if (k === "bind") return (...a: unknown[]) => wrap(f.apply(t, a) as D1PreparedStatement);
          return k === "all" || k === "first" || k === "run" ? (...a: unknown[]) => around(() => f.apply(t, a) as Promise<unknown>) : f;
        },
      });
    return { prepare: (q: string) => wrap(db.prepare(q)), batch: (s: D1PreparedStatement[]) => around(() => db.batch(s)) } as unknown as D1Database;
  };
  dbs.forEach((k, i) => (w.env[k] = watched(real[i]!)));
  if (when === "before") w.hook.before = () => tick();
  else w.hook.after = () => tick();
  await w.settle().catch(() => undefined);
  dbs.forEach((k, i) => (w.env[k] = real[i]!));
  w.hook.before = w.hook.after = undefined;
  const reached = dead;
  // Whatever was half done: each photo has a copy that a row names and that is the photo.
  for (const [id, good] of await w.vouched()) if (good < 1) throw new Error(`cut ${when} ${n}: ${id} has no copy left`);
  // The runtime starts a failed alarm again.
  for (const o of [...w.keepers.all.values(), ...w.transfers.all.values(), ...[...w.uploads.all.values()].filter((u) => u.storage.data.size > 0)]) o.storage.alarmAt ??= Date.now();
  w.uploads.restart();
  await w.settleFor(9);
  const wrong = await check(w);
  if (wrong) throw new Error(`cut ${when} ${n}: ${wrong}`);
  if ((await w.waiting()).length) throw new Error(`cut ${when} ${n}: ${JSON.stringify(await w.waiting())}`);
  // No file without a row, but for those noted to be deleted.
  const named = new Set((await w.rows<{ path: string }>("SELECT path FROM photos_replica UNION SELECT path FROM photos_file_delete UNION SELECT path FROM photos_trash_file UNION SELECT path FROM photos_shard")).map((x) => x.path));
  for (const b of w.buckets.keys()) for (const f of w.on(b.replace(".test", ""))) if (!named.has(f)) throw new Error(`cut ${when} ${n}: ${b} holds ${f}, which nothing names`);
  restoreGlobals();
  closeDatabases();
  return reached;
}
/** Every `of`-th moment, from the `nth`; returns how many moments there are. */
export async function everyCut(world: () => Promise<CutWorld>, when: "before" | "after", nth: number, of: number, check: Check): Promise<number> {
  let n = nth;
  while (await cut(world, n, when, check)) n += of;
  return n;
}

/** Everything the keeper does in one go: a damaged copy, a new backup to fill, and a backup that became a spare. */
export async function busy(): Promise<CutWorld> {
  const w = await placementWorld();
  const cons = [await w.bucket("r2", "primary"), await w.bucket("b2", "backup")];
  const ids = [await w.photo(), await w.photo()];
  await w.run();
  await w.settle();
  const [r] = (await w.copies(ids[0]!)).filter((c) => c.connection_id === cons[1]!.id);
  w.buckets.get("b2.test")!.objects.delete(r!.path);
  await w.rows("UPDATE photos_replica SET state = 'missing' WHERE id = ? RETURNING id", r!.id);
  cons.push(await w.bucket("nas", "backup"));
  await w.patch(cons[1]!, { role: "spare" });
  return { ...w, cons, ids };
}

/** The same where every copy is too large for one alarm. The queue looks in on those every two minutes, so the clock has to go on. */
export async function busyLarge(): Promise<CutWorld> {
  const w = await busy();
  return {
    ...w,
    settle: async () => {
      for (let i = 0; i < 4; i++) {
        await w.settle();
        pass(2 * 60_000 + 1);
      }
    },
  };
}
export const busyLargeDone: Check = async (w) => {
  // One whose very start went unanswered is known to the bucket alone. It holds no bytes, and the bucket's own rule ends it.
  const left = [...w.buckets.values()].reduce((n, b) => n + [...b.uploads.values()].filter((u) => u.parts.size > 0).length, 0);
  const kept = [...w.transfers.all.values()].flatMap((q) => [...q.storage.data.keys()].filter((k) => k.startsWith("large:")));
  const reserved = [...w.ledgers.all.values()].flatMap((l) => [...l.storage.data.keys()].filter((k) => k.startsWith("rsv:")));
  return (await busyDone(w)) ?? (left + kept.length + reserved.length ? `${left} uploads, ${kept.length} large copies and ${reserved.length} reservations are left` : null);
};

/** All of `busy` is done: two copies of each photo, on r2 and on the new backup. */
export const busyDone: Check = async (w) => {
  const want = JSON.stringify([[w.cons[0]!.id, "ok"], [w.cons[2]!.id, "ok"]].sort());
  for (const id of w.ids) {
    const rows = JSON.stringify((await w.copies(id)).map((r) => [r.connection_id, r.state]).sort());
    if (rows !== want) return rows;
  }
  return [...(await w.vouched()).values()].every((x) => x === 2) ? null : "a copy is not the photo";
};
