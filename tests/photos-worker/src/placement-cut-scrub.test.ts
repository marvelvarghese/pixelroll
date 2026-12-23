import type { ScrubRun } from "@saas/contracts/placement";
import { data, restoreGlobals } from "./hub-world";
import { everyCut, type CutWorld } from "./placement-cuts";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});

/** One copy is gone, one is damaged, and a scrub is about to find out. */
async function scrubbing(): Promise<CutWorld> {
  const w = await placementWorld();
  const cons = [await w.bucket("r2", "primary"), await w.bucket("b2", "backup")];
  const ids = [await w.photo(), await w.photo()];
  await w.settle();
  const at = async (i: number, c: number) => (await w.copies(ids[i]!)).find((x) => x.connection_id === cons[c]!.id)!.path;
  w.buckets.get("b2.test")!.objects.delete(await at(0, 1));
  Object.assign(w.buckets.get("r2.test")!.objects.get(await at(1, 0))!, { body: new TextEncoder().encode("2 rebmun otohp"), etag: "changed" });
  await w.call("/storage/scrubs", "POST", {});
  return { ...w, cons, ids };
}

const repaired = async (w: CutWorld): Promise<string | null> => {
  const good = [...(await w.vouched()).values()];
  if (good.some((n) => n !== 2)) return `copies: ${good.join()}`;
  const [run] = await data<ScrubRun[]>(await w.call("/storage/scrubs"));
  return run!.finishedAt && run!.missing + run!.mismatch === 2 && run!.repaired === 2 ? null : JSON.stringify(run);
};

it.each(["before", "after"] as const)("a scrub and what it repairs, cut %s each step, find the same and repair it all", async (when) => {
  expect(await everyCut(scrubbing, when, 1, 1, repaired)).toBeGreaterThan(60);
}, 300_000);
