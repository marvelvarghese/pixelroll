import type { StorageConnection } from "@saas/contracts/photos";
import { fakeS3, type FakeS3 } from "../../storage-adapters/src/fakes/s3";
import { data, pass, type hubWorld } from "./hub-world";
import { photosWorld } from "./photos-world";

// Photos on several buckets, each its own provider, with the keeper and the
// transfer queue running: the whole of placement, on SQLite. A test can break
// a bucket, or stop everything at any one request or database call.

export type Bucket = FakeS3 & { down?: boolean };

export async function placementWorld() {
  const w = await photosWorld();
  const buckets = new Map<string, Bucket>();
  /** Buckets to be made with Object Lock. */
  const locks = new Set<string>();
  /** Runs before every request to a bucket; may throw, or answer in its place. */
  const hook: { before?: ((host: string, method: string, key: string) => Response | void | Promise<Response | void>) | undefined; /** Runs once the bucket has done it; may throw, as when its answer is lost. */ after?: (() => void) | undefined } = {};
  globalThis.fetch = (async (u: string, i?: RequestInit) => {
    const url = new URL(u);
    const answer = await hook.before?.(url.host, i?.method ?? "GET", decodeURIComponent(url.pathname.slice(1)));
    if (answer) return answer;
    const b = buckets.get(url.host);
    if (!b || b.down) throw new TypeError("fetch failed");
    const res = await b.fetchFn(u, i);
    hook.after?.();
    return res;
  }) as typeof fetch;

  /** Connects a bucket at `<name>.test`; the name is its provider too. */
  const bucket = async (name: string, role: StorageConnection["role"], over: Record<string, unknown> = {}): Promise<StorageConnection> => {
    if (!buckets.has(`${name}.test`)) buckets.set(`${name}.test`, fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret", lock: locks.has(name) }));
    return w.connect({ label: name, role, rootPath: "pix", credentials: { endpoint: `https://${name}.test`, bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret" }, ...over });
  };
  const on = (name: string) => [...buckets.get(`${name}.test`)!.objects.keys()].filter((k) => !k.includes(".pixelroll/"));
  /** Originals only: what is not under `.photos/`. */
  const originals = (name: string) => on(name).filter((k) => !k.includes(".photos/"));

  /** Lets the keeper and the queue run until neither has anything to do now. */
  const settle = async (rounds = 200): Promise<void> => {
    for (let i = 0; i < rounds; i++) {
      let rang = await w.keepers.ring();
      rang += await w.transfers.ring();
      // Large copies are made by objects of their own (large-copy.ts).
      rang += await w.uploads.ring();
      if (rang === 0) return;
    }
    throw new Error("the keeper never comes to rest");
  };
  /** The same, with hours going by, for what waits before it is tried again. */
  const settleFor = async (hours: number): Promise<void> => {
    for (let i = 0; i < hours; i++) {
      await settle();
      pass(60 * 60 * 1000 + 1000);
    }
    await settle();
  };
  const idx = w.env.DB_IDX_00 as D1Database;
  const rows = async <T>(sql: string, ...p: unknown[]): Promise<T[]> => (await idx.prepare(sql).bind(...p).all<T>()).results;
  const copies = (assetId: string) => rows<{ id: string; connection_id: string; path: string; state: string }>("SELECT id, connection_id, path, state FROM photos_replica WHERE asset_id = ? ORDER BY connection_id", assetId);
  const state = async (assetId: string) => (await rows<{ replica_state: string }>("SELECT replica_state FROM photos_asset WHERE id = ?", assetId))[0]?.replica_state;
  const waiting = () => rows<{ asset_id: string; held: number; missing: number; reason: string; risk: number; not_before: number; attempts: number }>("SELECT asset_id, held, missing, reason, risk, not_before, attempts FROM photos_repair ORDER BY risk, asset_id");
  const patch = async (con: StorageConnection, body: Record<string, unknown>) => data<StorageConnection>(await w.call(`/storage/connections/${con.id}`, "PATCH", body));
  let n = 0;
  /** A photo with bytes of its own. */
  const photo = (headers: Record<string, string> = {}, actor?: string) => w.add(new TextEncoder().encode(`photo number ${++n}`), "image/jpeg", headers, actor);
  /**
   * Every photo has a copy a row vouches for, whose bytes are the photo's: the
   * one thing nothing may ever break. Returns how many good copies each has.
   */
  const vouched = async (): Promise<Map<string, number>> => {
    const out = new Map<string, number>();
    const label = new Map((await data<StorageConnection[]>(await w.call("/storage/connections"))).map((c) => [c.id, c.label]));
    for (const r of await rows<{ asset_id: string; connection_id: string; path: string; sha256: string }>("SELECT a.id AS asset_id, r.connection_id, r.path, r.sha256 FROM photos_asset a LEFT JOIN photos_replica r ON r.asset_id = a.id AND r.state IN ('ok', 'suspect', 'draining')")) {
      const body = r.path ? buckets.get(`${label.get(r.connection_id)}.test`)?.objects.get(r.path)?.body : undefined;
      const good = body !== undefined && Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(body))).toString("hex") === r.sha256;
      out.set(r.asset_id, (out.get(r.asset_id) ?? 0) + (good ? 1 : 0));
    }
    // Kept as shards: enough of them that are what the photo was cut into are one more.
    for (const e of await rows<{ asset_id: string; k: number; sums: string }>("SELECT asset_id, k, sums FROM photos_erasure")) {
      const right = new Set<number>();
      for (const h of await rows<{ shard_index: number; connection_id: string; path: string }>("SELECT shard_index, connection_id, path FROM photos_shard WHERE asset_id = ?", e.asset_id)) {
        const body = buckets.get(`${label.get(h.connection_id)}.test`)?.objects.get(h.path)?.body;
        if (body && Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(body))).toString("hex") === (JSON.parse(e.sums) as string[])[h.shard_index]) right.add(h.shard_index);
      }
      if (right.size >= e.k) out.set(e.asset_id, (out.get(e.asset_id) ?? 0) + 1);
    }
    return out;
  };
  return { ...w, buckets, locks, hook, bucket, on, originals, settle, settleFor, rows, copies, state, waiting, patch, photo, vouched };
}
export type PlacementWorld = Awaited<ReturnType<typeof placementWorld>>;
export type HubWorld = Awaited<ReturnType<typeof hubWorld>>;
