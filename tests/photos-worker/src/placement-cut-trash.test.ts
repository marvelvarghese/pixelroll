import { pass, restoreGlobals } from "./hub-world";
import { everyCut, type CutWorld } from "./placement-cuts";
import { placementWorld } from "./placement-world";

const realWarn = console.warn;
beforeEach(() => void (console.warn = () => undefined));
afterEach(() => {
  console.warn = realWarn;
  restoreGlobals();
});
const DAY = 86_400_000;

/** Two photos were deleted; a third lives. */
async function deleted(): Promise<CutWorld> {
  const w = await placementWorld();
  const cons = [await w.bucket("a", "primary"), await w.bucket("b", "backup")];
  const ids = [await w.photo(), await w.photo(), await w.photo()];
  await w.settle();
  await w.post("/assets:trash", { assetIds: ids.slice(0, 2) });
  await w.post("/assets:delete", { assetIds: ids.slice(0, 2) });
  await w.settled();
  return { ...w, cons, ids: ids.slice(2) };
}
const inTrash = async (w: CutWorld): Promise<string | null> => {
  for (const n of ["a", "b"]) {
    const files = w.on(n).filter((k) => k.includes("trash")).map((k) => new TextDecoder().decode(w.buckets.get(`${n}.test`)!.objects.get(k)!.body)).sort();
    if (files.join() !== "photo number 1,photo number 2") return `${n}: ${files.join()}`;
    if (w.on(n).length !== 3) return `${n}: ${w.on(n).join()}`;
  }
  return null;
};
/** The same two, whose days in the trash are over. */
async function due(): Promise<CutWorld> {
  const w = await deleted();
  await w.settle();
  pass(8 * DAY);
  return w;
}
/** The same two, still where they were when somebody empties the trash. */
async function emptied(): Promise<CutWorld> {
  const w = await deleted();
  for (const c of w.cons) await w.call(`/storage/connections/${c.id}/trash:empty`, "POST");
  return w;
}
const nothing = async (w: CutWorld): Promise<string | null> => {
  const left = ["a", "b"].map((n) => w.on(n).length).join();
  const used = (await Promise.all(w.cons.map((c) => w.connection(c.id)))).map((c) => c.usedBytes);
  // A stop can leave bytes counted that are free, never the other way round.
  if (used.some((n) => n! < "photo number 3".length)) return `counted ${used.join()}`;
  return left === "1,1" ? null : left;
};

describe.each(["before", "after"] as const)("cut %s each step", (when) => {
  it("deleted photos' files are in the trash, whole and once", async () => void expect(await everyCut(deleted, when, 1, 1, inTrash)).toBeGreaterThan(20), 120_000);
  it("they are deleted when their days are over", async () => void expect(await everyCut(due, when, 1, 1, nothing)).toBeGreaterThan(15), 120_000);
  it("an emptied trash is empty", async () => void expect(await everyCut(emptied, when, 1, 1, nothing)).toBeGreaterThan(15), 120_000);
});
