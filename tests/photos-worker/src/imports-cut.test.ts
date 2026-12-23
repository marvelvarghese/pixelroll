import { sweepImports } from "@photos-worker/imports/engine";
import { sweepJobs } from "@photos-worker/jobs";
import { closeDatabases } from "./d1-sqlite";
import { pass, restoreGlobals } from "./hub-world";
import { importsWorld, killedAt, shot } from "./imports-world";

// A folder's import killed at each request and database call in turn. Taken up
// again it ends the same: each file one photo, with its own file as its copy, no
// photo without thumbnails, and nothing about the files changed.

afterEach(restoreGlobals);

async function killed(n: number, when: "before" | "after"): Promise<boolean> {
  const w = await importsWorld();
  const a = await w.bucket("a", "primary");
  w.put("a", "x/1.jpg", shot(1));
  w.put("a", "x/1 (copy).jpg", shot(1));
  w.put("a", "x/2.jpg", shot(2));
  const before = w.theirs("a");
  const { id } = ((await (await w.begin(a.id)).json()) as { data: { id: string } }).data;
  // Found first, so that only the work itself is cut.
  const reached = await killedAt(w, n, when, () => w.work(0));
  const say = `${when} ${n}`;
  w.started.length = 0;
  if ((await w.look(id)).state === "failed") await w.act(id, "resume");
  else {
    pass(4 * 3_600_000);
    await sweepImports(w.env as never);
  }
  expect([say, await w.work()]).toEqual([say, []]);
  pass(2 * 3_600_000);
  await sweepJobs(w.env as never);
  expect([say, await w.run()]).toEqual([say, []]);
  const { state, counts } = await w.look(id);
  expect([say, state, counts.added, counts.duplicate, counts.waiting, counts.failed]).toEqual([say, "done", 2, 1, 0, 0]);
  expect([say, await w.rows("SELECT count(*) AS n, sum(pipeline_state = 'done') AS made FROM photos_asset")]).toEqual([say, [{ n: 2, made: 2 }]]);
  expect([say, (await w.rows("SELECT r.path FROM photos_replica r JOIN photos_adopted_file f ON f.path = r.path AND f.asset_id = r.asset_id")).length]).toEqual([say, 2]);
  expect([say, (await w.rows("SELECT id FROM photos_replica WHERE asset_id IS NOT NULL")).length]).toEqual([say, 2]);
  expect([say, w.theirs("a")]).toEqual([say, before]);
  restoreGlobals();
  closeDatabases();
  return reached;
}

it.each(["before", "after"] as const)("killed %s each step, it ends as if nothing had happened", async (when) => {
  let n = 1;
  while (await killed(n, when)) n++;
  expect(n).toBeGreaterThan(40);
}, 120_000);
