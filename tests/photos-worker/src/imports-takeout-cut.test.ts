import type { PhotoAlbum } from "@saas/contracts/photos";
import { LIMITS } from "@photos-worker/imports/bring";
import { sweepImports } from "@photos-worker/imports/engine";
import { sweepJobs } from "@photos-worker/jobs";
import { sweepUploads } from "@photos-worker/uploads";
import { movie } from "../../media/src/build";
import { closeDatabases } from "./d1-sqlite";
import { data, pass, restoreGlobals } from "./hub-world";
import { importsWorld, killedAt, liveClip, liveStill, shot } from "./imports-world";
import { side, zipOf } from "./takeout-zip";

// A Takeout in two archives, killed at each request and database call in turn.
// Taken up again it ends as one that was never touched: each photo once, with
// one file, in its album, and with what its sidecar says.

const { small } = LIMITS;
afterEach(() => {
  LIMITS.small = small;
  restoreGlobals();
});
const P = "Takeout/Google Photos";

async function killed(n: number, when: "before" | "after", large: boolean): Promise<boolean> {
  const w = await importsWorld();
  await w.bucket("a", "primary");
  const live = Date.UTC(2023, 4, 1, 10);
  if (large) {
    LIMITS.small = 100_000;
    const body = new Uint8Array(300_000);
    body.set(movie({ brand: "isom", created: Date.UTC(2022, 1, 3) }));
    w.put("a", "x/1.zip", zipOf([{ name: `${P}/Nepal/long.mp4`, body }]));
    w.put("a", "x/2.zip", zipOf([{ name: `${P}/Nepal/long.mp4.json`, body: side({ title: "long.mp4", description: "Kept" }) }]));
  } else {
    w.put("a", "x/1.zip", zipOf([{ name: `${P}/Nepal/1.jpg`, body: shot(1) }, { name: `${P}/Photos from 2019/1.jpg`, body: shot(1) }, { name: `${P}/Photos from 2019/copy.jpg`, body: shot(1) }, { name: `${P}/Nepal/3.jpg`, body: liveStill("X") }]));
    w.put("a", "x/2.zip", zipOf([{ name: `${P}/Photos from 2019/1.jpg.json`, body: side({ title: "1.jpg", description: "Kept", people: [{ name: "Ann" }] }) }, { name: `${P}/Nepal/3.mov`, body: liveClip("X") }, { name: `${P}/Nepal/3.jpg.json`, body: side({ title: "3.jpg" }, live) }]));
  }
  const before = w.theirs("a");
  const [con] = await data<{ id: string }[]>(await w.call("/storage/connections"));
  const { id } = await w.post<{ id: string }>(`/libraries/${w.libraryId}/imports`, { kind: "takeout", connectionId: con!.id, folder: "x" });
  const reached = await killedAt(w, n, when, () => w.work(0));
  const say = `${when} ${n}`;
  w.started.length = 0;
  const { state } = await w.look(id);
  if (state === "failed") await w.act(id, "resume");
  else {
    pass(4 * 3_600_000);
    await sweepImports(w.env as never);
  }
  expect([say, await w.work()]).toEqual([say, []]);
  pass(2 * 3_600_000);
  await sweepJobs(w.env as never);
  await sweepUploads(w.env as never);
  expect([say, await w.run()]).toEqual([say, []]);
  const { counts, state: end } = await w.look(id);
  expect([say, end, counts.added, counts.duplicate, counts.waiting, counts.failed, counts.skipped]).toEqual([say, "done", ...(large ? [1, 0] : [3, 2]), 0, 0, 0]);
  expect([say, (await w.rows("SELECT id FROM photos_asset WHERE pipeline_state = 'done'")).length]).toEqual([say, large ? 1 : 3]);
  expect([say, w.originals("a").filter((k) => !k.startsWith("pix/x/")).length]).toEqual([say, large ? 1 : 3]);
  expect([say, (await w.json<unknown[]>("/uploads")).length]).toEqual([say, 0]);
  expect([say, (await w.json<PhotoAlbum[]>("/albums")).map((a) => [a.name, a.assetCount])]).toEqual([say, [["Nepal", large ? 1 : 2]]]);
  expect([say, (await w.rows<{ edits: string }>("SELECT edits FROM photos_asset_edit")).filter((e) => e.edits.includes("Kept")).length]).toEqual([say, 1]);
  if (!large) expect([say, (await w.rows("SELECT asset_id FROM photos_asset_tag")).length, (await w.rows("SELECT id FROM photos_asset WHERE kind = 'live'")).length]).toEqual([say, 1, 1]);
  expect([say, w.theirs("a")]).toEqual([say, before]);
  expect([say, await w.rows("SELECT name FROM photos_import_file")]).toEqual([say, []]);
  restoreGlobals();
  closeDatabases();
  return reached;
}

it.each(["before", "after"] as const)("killed %s each step, it ends as if nothing had happened", async (when) => {
  let n = 1;
  while (await killed(n, when, false)) n++;
  expect(n).toBeGreaterThan(80);
}, 240_000);

it.each(["before", "after"] as const)("a large file killed %s each step is one photo with one file", async (when) => {
  let n = 1;
  while (await killed(n, when, true)) n++;
  expect(n).toBeGreaterThan(40);
}, 240_000);
