import type { PhotosLibrary, StorageConnection } from "@saas/contracts/photos";
import type { StoragePolicy, StoragePool } from "@saas/contracts/placement";
import { agentWorld } from "./agent-world";
import { data, pass, restoreGlobals } from "./hub-world";
import { importsWorld, shot } from "./imports-world";

// A folder at home whose photos were taken in where they are (PXM-1, PXG-5).
// They are the person's own files: whatever becomes of the photos or of the
// connection, by whichever computer the folder is reached, they stay as they were.

afterEach(restoreGlobals);
const HOUR = 3_600_000;

async function world() {
  const w = await agentWorld(await importsWorld());
  const homes: Awaited<ReturnType<typeof w.atHome>>[] = [];
  const at = async (name: string, files?: (typeof homes)[number]["home"]["files"]) => {
    const h = await w.atHome(name, {}, files);
    homes.push(h);
    return h;
  };
  const a = await at("PC");
  const files = a.home.files;
  ["IMG_1.jpg", "IMG_2.jpg"].forEach((n, i) => files.set(`Trips/${n}`, { bytes: shot(i), modifiedAt: 1_600_000_000_000 }));
  const theirs = () => Object.fromEntries([...files].filter(([k]) => k.startsWith("Trips/")).map(([k, f]) => [k, Buffer.from(f.bytes).toString("base64")]));
  const add = async (agentId: string, label: string, more: object = {}) => data<StorageConnection>(await w.call("/storage/connections", "POST", { provider: "home-agent", agentId, folder: "nas", rootPath: "", label, role: "backup", ...more }, "usr_owner"));
  /** Time goes by with the computers there. */
  const hours = async (n: number, each = 1) => {
    for (let i = 0; i < n; i += each) {
      pass(each * HOUR);
      for (const h of homes) await h.comes();
      await w.governors.ring();
      await w.settle();
    }
  };
  const forGood = async (assetIds: string[]) => {
    for (const what of ["trash", "delete"]) expect((await w.photos(`/assets:${what}`, { method: "POST", body: JSON.stringify({ assetIds }) })).status).toBeLessThan(300);
    await w.run();
    await hours(9 * 24, 6);
  };
  const drain = async (c: StorageConnection) => {
    expect((await w.call(`/storage/connections/${c.id}/drain`, "POST")).status).toBeLessThan(300);
    await hours(48);
  };
  const on = async (c: StorageConnection) => (await w.rows<{ path: string }>("SELECT path FROM photos_replica WHERE connection_id = ? AND asset_id IS NOT NULL ORDER BY path", c.id)).map((r) => r.path);
  /** Another library's copy of the folder, or this one's. */
  const bring = async (c: StorageConnection, folder: string, library = w.libraryId) => {
    const res = await w.begin(c.id, folder, { library });
    expect(res.status).toBe(201);
    const { id } = await data<{ id: string }>(res);
    expect([...(await w.work()), ...(await w.run())]).toEqual([]);
    return { ...(await w.look(id)), items: await w.items(id) };
  };
  return { ...w, a, at, files, theirs, add, hours, forGood, drain, on, bring };
}

/** The folder taken in, and a bucket for the copies PixelRoll makes. */
async function taken() {
  const w = await world();
  const r2 = await w.bucket("r2", "primary");
  const one = await w.add(w.a.agentId, "One");
  const done = await w.bring(one, "Trips");
  expect(done.counts).toMatchObject({ added: 2 });
  await w.hours(3);
  expect(await w.on(one)).toEqual(["Trips/IMG_1.jpg", "Trips/IMG_2.jpg"]);
  return { ...w, r2, one, before: w.theirs(), ids: done.items.map((i) => i.assetId!) };
}
type Taken = Awaited<ReturnType<typeof taken>>;

const ends: [string, (w: Taken) => Promise<unknown>][] = [
  ["its photo is deleted for good", async (w) => (await w.forGood(w.ids), expect(await w.rows("SELECT id FROM photos_asset")).toEqual([]))],
  ["its storage is emptied and removed", async (w) => {
    await w.bucket("b2", "backup");
    await w.drain(w.one);
    expect(await w.on(w.one)).toEqual([]);
    expect((await w.call(`/storage/connections/${w.one.id}`, "DELETE")).status).toBeLessThan(300);
  }],
  ["storage is evened out, and its rule wants no copy there any more", async (w) => {
    const pool = await data<StoragePool>(await w.call("/storage/pools", "POST", { name: "Cloud", connectionIds: [w.r2.id] }));
    await data<StoragePolicy>(await w.call("/storage/policies", "POST", { name: "Cloud", isDefault: true, rules: [{ match: { any: true }, copies: [{ pool: pool.id, count: 1 }] }] }));
    await w.hours(3);
    expect((await w.call("/storage/rebalances", "POST", {})).status).toBe(202);
    await w.hours(5);
    // Still counted, too: moving it would free nothing.
    expect(await w.on(w.one)).toEqual(["Trips/IMG_1.jpg", "Trips/IMG_2.jpg"]);
  }],
  ["its storage is a spare that is not needed", async (w) => {
    await w.bucket("b2", "backup");
    await w.patch(w.one, { role: "spare" });
    await w.hours(48);
    expect(await w.on(w.one)).toEqual([]);
  }],
];

describe("a person's own file at home stays as it was", () => {
  it.each(ends)("when %s", async (_what, end) => {
    const w = await taken();
    await end(w);
    expect(w.theirs()).toEqual(w.before);
    expect([...w.files.keys()].filter((k) => k.includes("trash") && k.includes("IMG_"))).toEqual([]);
  });

  it.each(ends)("reached through another computer since, when %s", async (_what, end) => {
    const w = await taken();
    const b = await w.at("New PC", w.files);
    expect((await w.call(`/storage/connections/${w.one.id}:reauth`, "POST", { agentId: b.agentId, folder: "nas" })).status).toBe(200);
    await end(w);
    expect(w.theirs()).toEqual(w.before);
  });

  it.each(ends)("when the folder is two connections, and %s", async (_what, end) => {
    const w = await world();
    const r2 = await w.bucket("r2", "primary");
    const one = await w.add(w.a.agentId, "One");
    await w.a.end.leaves();
    const b = await w.at("Laptop", w.files);
    // Somebody was wrong about it.
    const two = await w.add(b.agentId, "Two", { separate: true });
    await w.hours(2);
    const before = w.theirs();
    const done = await w.bring(one, "Trips");
    expect((await w.bring(two, "Trips")).counts).toMatchObject({ added: 0, duplicate: 2 });
    await w.hours(3);
    await end({ ...w, r2, one, before, ids: done.items.map((i) => i.assetId!) });
    if (await w.connection(two.id)) await w.drain(two);
    expect(w.theirs()).toEqual(before);
  });
});

it("waits while the computer is off half way, and goes on when it is back, with no file blamed for it", async () => {
  const w = await world();
  await w.bucket("r2", "primary");
  const one = await w.add(w.a.agentId, "One");
  for (let i = 2; i < 40; i++) w.files.set(`Trips/IMG_${i + 1}.jpg`, { bytes: shot(i), modifiedAt: 1_600_000_000_000 });
  const before = w.theirs();
  // Gone while the seventh photo is read.
  const link = w.a.home.link;
  const work = link.work.bind(link);
  let [reads, off] = [0, false];
  link.work = async (...a: Parameters<typeof work>) => {
    if (a[0] === "file.read" && ++reads === 7) {
      off = true;
      await w.a.end.leaves();
    }
    return work(...a);
  };
  const res = await w.begin(one.id, "Trips");
  const { id } = await data<{ id: string }>(res);
  const seen: string[] = [];
  // Its waiting: the computer comes back after a while.
  const ring = w.governors.ring;
  let waits = 0;
  w.governors.ring = async () => {
    if (off) {
      const now = await w.look(id);
      seen.push(`${now.state} ${now.problem} failed ${now.counts.failed} skipped ${now.counts.skipped}`);
      if (++waits >= 3) await w.a.comes();
    }
    return ring();
  };
  expect(await w.work()).toEqual([]);
  expect(off).toBe(true);
  expect(seen).toContain("running storage_unavailable failed 0 skipped 0");
  expect(await w.look(id)).toMatchObject({ state: "done", problem: null, counts: { found: 40, added: 40, failed: 0, skipped: 0 } });
  expect(w.theirs()).toEqual(before);
}, 30_000);

it("a folder that is only read is seen whole, taken in, and not written to", async () => {
  const w = await world();
  await w.bucket("r2", "primary");
  const files: typeof w.files = new Map([...w.files]);
  const c = await w.atHome("NAS", { folders: [{ name: "nas", kind: "smb", readOnly: true }] }, files);
  const before = new Map(files);
  const added = await data<StorageConnection>(await w.call("/storage/connections", "POST", { provider: "home-agent", agentId: c.agentId, folder: "nas", label: "Old photos", role: "spare" }));
  expect(added).toMatchObject({ rootPath: "nas", mode: "ro" });
  expect((await w.bring(added, "Trips")).counts).toMatchObject({ added: 2 });
  for (let i = 0; i < 6; i++) {
    pass(HOUR);
    await c.comes();
    await w.governors.ring();
    await w.settle();
  }
  expect(files).toEqual(before);
  // They have a copy where PixelRoll may write.
  expect(w.originals("r2")).toHaveLength(2);
});

it("a file PixelRoll wrote through one connection is not taken in through another into another library, where it would go with the first photo", async () => {
  const w = await world();
  await w.bucket("r2", "primary");
  const one = await w.add(w.a.agentId, "One");
  await w.a.end.leaves();
  const b = await w.at("Laptop", w.files);
  const two = await w.add(b.agentId, "Two", { separate: true });
  await w.hours(2);
  const id = await w.photo();
  await w.run();
  await w.hours(3);
  const c = (await w.copies(id)).find((x) => x.connection_id === one.id || x.connection_id === two.id)!;
  const other = await data<PhotosLibrary>(await w.photos("/libraries", { method: "POST", body: JSON.stringify({ name: "Other" }) }));
  const through = c.connection_id === one.id ? two : one;
  const done = await w.bring(through, c.path.split("/").slice(0, -1).join("/"), other.id);
  expect(done.counts).toMatchObject({ found: 0, added: 0 });
  await w.forGood([id]);
  expect(await w.rows("SELECT id FROM photos_asset")).toEqual([]);
});
