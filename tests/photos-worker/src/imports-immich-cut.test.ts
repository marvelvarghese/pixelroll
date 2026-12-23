import type { PhotoAlbum } from "@saas/contracts/photos";
import { LIMITS } from "@photos-worker/imports/bring";
import { sweepImports } from "@photos-worker/imports/engine";
import { sweepJobs } from "@photos-worker/jobs";
import { sweepUploads } from "@photos-worker/uploads";
import { movie } from "../../media/src/build";
import { closeDatabases } from "./d1-sqlite";
import { pass, restoreGlobals } from "./hub-world";
import { immichWorld, KEY } from "./immich-source";
import { killedAt, liveClip, liveStill, shot } from "./imports-world";

// An import from a server killed at each request and database call in turn:
// taken up again, or run a second time, it ends as one that was never touched.
// Each photo once, with one file, in its album, and what was said about it kept.

const { small } = LIMITS;
afterEach(() => {
  LIMITS.small = small;
  restoreGlobals();
});

/** `large`: one file that takes an upload of its own, with nothing else to cut. */
async function killed(n: number, when: "before" | "after", large: boolean): Promise<boolean> {
  const w = await immichWorld();
  await w.bucket("a", "primary");
  if (large) {
    LIMITS.small = 100_000;
    const body = new Uint8Array(300_000);
    body.set(movie({ brand: "isom", created: Date.UTC(2022, 1, 3) }));
    w.server.add({ n: 11, name: "long.mp4", body, description: "Kept" });
  } else {
    w.server.add({ n: 11, name: "1.jpg", body: shot(1), description: "Kept" }, { n: 12, name: "2.jpg", body: shot(1) }, { n: 13, name: "3.jpg", body: liveStill("X"), clip: 14, taken: "2023-05-01T10:00:00.000Z" }, { n: 14, name: "3.mov", body: liveClip("X"), visibility: "hidden", taken: "2023-05-01T10:00:00.000Z" });
  }
  w.server.albums.push({ n: 21, name: "Nepal", of: [11, 13] });
  const { id } = ((await (await w.start()).json()) as { data: { id: string } }).data;
  const reached = await killedAt(w, n, when, () => w.work(0));
  const say = `${when} ${n}`;
  w.started.length = 0;
  const { state } = await w.look(id);
  if (state === "failed") await w.resume(id, KEY);
  else if (state === "running") {
    pass(4 * 3_600_000);
    await sweepImports(w.env as never);
  }
  expect([say, await w.work()]).toEqual([say, []]);
  pass(2 * 3_600_000);
  await sweepJobs(w.env as never);
  await sweepUploads(w.env as never);
  expect([say, await w.run()]).toEqual([say, []]);
  const { counts, state: end } = await w.look(id);
  expect([say, end, counts.added, counts.duplicate, counts.waiting, counts.failed, counts.skipped]).toEqual([say, "done", ...(large ? [1, 0] : [3, 1]), 0, 0, 0]);
  expect([say, (await w.rows("SELECT id FROM photos_asset WHERE pipeline_state = 'done'")).length]).toEqual([say, large ? 1 : 3]);
  // No second file of any photo is left behind, and no upload is still open.
  expect([say, w.originals("a").length]).toEqual([say, large ? 1 : 3]);
  expect([say, (await w.json<unknown[]>("/uploads")).length]).toEqual([say, 0]);
  expect([say, (await w.json<PhotoAlbum[]>("/albums")).map((a) => [a.name, a.assetCount])]).toEqual([say, [["Nepal", large ? 1 : 2]]]);
  expect([say, await w.rows("SELECT edits FROM photos_asset_edit")]).toEqual([say, [{ edits: expect.stringContaining("Kept") }]]);
  if (!large) expect([say, await w.rows("SELECT kind, visibility AS v FROM photos_asset ORDER BY kind")]).toEqual([say, [{ kind: "image", v: "timeline" }, { kind: "live", v: "timeline" }, { kind: "video", v: "hidden" }]]);
  if (state !== "done") expect([say, (await w.grants()).at(-1)!.status]).toEqual([say, "revoked"]);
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
