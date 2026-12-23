import type { ImportItem, PhotoImport } from "@saas/contracts/photos-imports";
import { ImportWorkflow, type ImportParams } from "@photos-worker/imports/engine";
import { box, bytes, exifSegment, jpeg, movie, sof, u32 } from "../../media/src/build";
import { pass } from "./hub-world";
import { placementWorld } from "./placement-world";

// Imports as they run: the Workflow's steps done one after the other on the real
// Workers' code, with time going by while it waits.

/** A JPEG no other has, taken when it says. */
export const shot = (n: number | string, at = "2019:03:02 08:00:00") => jpeg(exifSegment({ 0x010f: { ascii: `Maker ${n}` }, 0x8769: { ifd: { 0x9003: { ascii: at }, 0x9011: { ascii: "+00:00" } } } }), sof(4000, 3000));

const keys = (key: string, v: string) => box("meta", box("hdlr", u32(0), u32(0), "mdta", new Uint8Array(13)), box("keys", u32(0), u32(1), box("mdta", key)), box("ilst", bytes(u32(v.length + 24), u32(1), box("data", u32(1), u32(0), v))));
const apple = (id: string) => bytes("Apple iOS\0\0\x01MM", [0, 1], [0, 17, 0, 2], u32(id.length + 1), u32(32), u32(0), id, [0]);
/** The two files of an iPhone's Live Photo. */
export const liveStill = (id: string) => jpeg(exifSegment({ 0x8769: { ifd: { 0x9003: { ascii: "2023:05:01 10:00:00" }, 0x9011: { ascii: "+00:00" }, 0x927c: { raw: apple(id) } } } }), sof(4000, 3000));
export const liveClip = (id: string) => movie({ brand: "qt  ", created: Date.UTC(2023, 4, 1, 10), extra: [keys("com.apple.quicktime.content.identifier", id)] });

export async function importsWorld() {
  const w = await placementWorld();
  const started: { id: string; params: ImportParams }[] = [];
  const used = new Set<string>();
  w.env.IMPORTS = {
    create: async (o: (typeof started)[number]) => {
      if (used.has(o.id)) throw new Error("instance exists");
      used.add(o.id);
      started.push(o);
    },
    get: async (id: string) => {
      if (!used.has(id)) throw new Error("no such instance");
    },
  };
  /** Waits seen since the last run, for tests about patience. */
  const slept: number[] = [];
  /** Runs what was started to its end, a failed step again as Workflows does. `tries` 0: the first failure ends it. */
  const work = async (tries = 3): Promise<Error[]> => {
    const errors: Error[] = [];
    while (started.length) {
      const o = started.shift()!;
      const step = {
        do: async (_n: string, a: unknown, b?: unknown) => {
          const f = (typeof a === "function" ? a : b) as () => Promise<unknown>;
          for (let i = 0; ; i++) {
            try {
              return structuredClone(await f());
            } catch (err) {
              if (i >= tries) throw err;
            }
          }
        },
        sleep: async (_n: string, ms: number) => {
          slept.push(ms);
          pass(ms);
          await w.indexers.ring();
          await w.governors.ring();
          await w.uploads.ring();
          await w.run();
        },
      };
      await new ImportWorkflow({} as never, w.env as never).run({ payload: o.params, timestamp: new Date(), instanceId: o.id } as never, step as never).catch((e: Error) => errors.push(e));
    }
    return errors;
  };
  /** Puts a file on a bucket as its owner would, not PixelRoll. */
  const put = (bucket: string, name: string, body: Uint8Array) =>
    void w.buckets.get(`${bucket}.test`)!.objects.set(`pix/${name}`, { body, etag: Buffer.from(name).toString("hex").padEnd(32, "0").slice(0, 32), meta: {}, at: Date.UTC(2020, 5, 1) });
  const begin = (connectionId: string, folder = "", over: { actor?: string; library?: string } = {}) =>
    w.photos(`/libraries/${over.library ?? w.libraryId}/imports`, { method: "POST", body: JSON.stringify({ kind: "folder", connectionId, folder }), ...(over.actor ? { actor: over.actor } : {}) });
  const look = (id: string) => w.json<PhotoImport>(`/imports/${id}`);
  const items = (id: string, q = "") => w.json<ImportItem[]>(`/imports/${id}/items${q}`);
  const act = (id: string, what: "cancel" | "resume" | "undo") => w.photos(`/imports/${id}:${what}`, { method: "POST" });
  /** Starts one and sees it through, thumbnails and all. */
  const bring = async (connectionId: string, folder = ""): Promise<PhotoImport> => {
    const res = await begin(connectionId, folder);
    if (res.status !== 201) throw new Error(`import: ${res.status} ${await res.text()}`);
    const { id } = ((await res.json()) as { data: PhotoImport }).data;
    const errors = [...(await work()), ...(await w.run())];
    if (errors.length) throw errors[0]!;
    return look(id);
  };
  /** Every file on a bucket that PixelRoll did not make: what must never change. */
  const theirs = (bucket: string) => new Map([...w.buckets.get(`${bucket}.test`)!.objects].filter(([k]) => !/ast_|\.photos\/|\.pixelroll/.test(k)).map(([k, o]) => [k, Buffer.from(o.body).toString("base64")]));
  return { ...w, started, slept, work, put, begin, look, items, act, bring, theirs };
}
/**
 * Does `work` with the Worker killed at its n-th database call or request to a
 * storage, before it is done or after it and before anyone hears. False when
 * there are not so many.
 */
export async function killedAt(w: ImportsWorld, n: number, when: "before" | "after", work: () => Promise<unknown>): Promise<boolean> {
  let calls = 0;
  let dead = false;
  const tick = () => {
    if (dead || ++calls === n) {
      dead = true;
      throw new Error("the Worker is gone");
    }
  };
  const around = async <T>(f: () => Promise<T>): Promise<T> => {
    if (when === "before") tick();
    const out = await f();
    if (when === "after") tick();
    return out;
  };
  const dbs = ["DB_CONTROL", "DB_IDX_00"] as const;
  const real = dbs.map((k) => w.env[k] as D1Database);
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => ({ real: s, bind: (...a: unknown[]) => wrap(s.bind(...a)), all: () => around(() => s.all()), first: () => around(() => s.first()), run: () => around(() => s.run()) }) as never;
  dbs.forEach((k, i) => (w.env[k] = { prepare: (q: string) => wrap(real[i]!.prepare(q)), batch: (s: { real: D1PreparedStatement }[]) => around(() => real[i]!.batch(s.map((x) => x.real))) } as never));
  if (when === "before") w.hook.before = () => tick();
  else w.hook.after = () => tick();
  await work().catch(() => undefined);
  dbs.forEach((k, i) => (w.env[k] = real[i]!));
  w.hook.before = w.hook.after = undefined;
  return dead;
}

export type ImportsWorld = Awaited<ReturnType<typeof importsWorld>>;
