import { pictureStore } from "@web-console-next/components/photos/picture-store";

const tick = () => new Promise((r) => setTimeout(r, 0));

function world(opts: { atOnce?: number; keep?: number } = {}) {
  let n = 0;
  const alive = new Set<string>();
  const urls = { createObjectURL: () => (alive.add(`blob:${++n}`), `blob:${n}`), revokeObjectURL: (u: string) => void alive.delete(u) };
  const store = pictureStore({ ...opts, urls });
  const asked: string[] = [];
  const pending = new Map<string, { ok: () => void; fail: () => void; signal: AbortSignal }>();
  const got = new Map<string, string | null>();
  const want = (key: string) =>
    store.want(key, (signal) => new Promise<Blob>((ok, fail) => (asked.push(key), pending.set(key, { ok: () => ok({} as Blob), fail: () => fail(new Error("no")), signal }))), (u) => got.set(key, u));
  return { store, alive, asked, pending, got, want };
}

it("reads so many at a time, and what was asked for last first", async () => {
  const w = world({ atOnce: 2 });
  for (const k of ["a", "b", "c", "d"]) w.want(k);
  await tick();
  expect(w.asked).toEqual(["d", "c"]);
  w.pending.get("d")!.ok();
  await tick();
  expect(w.asked).toEqual(["d", "c", "b"]);
  expect(w.got.get("d")).toBe("blob:1");
});

it("never reads one that left the screen before its turn, and stops one that is being read", async () => {
  const w = world({ atOnce: 1 });
  const [stopA, stopB] = [w.want("a"), w.want("b")];
  await tick();
  stopA();
  expect(w.pending.get("b")!.signal.aborted).toBe(false);
  stopB();
  expect(w.pending.get("b")!.signal.aborted).toBe(true);
  w.pending.get("b")!.fail();
  await tick();
  expect(w.asked).toEqual(["b"]);
  expect(w.got.size).toBe(0);
});

it("reads a picture once for all who show it, and again only when it did not come", async () => {
  const w = world();
  w.want("a");
  w.want("a");
  await tick();
  w.pending.get("a")!.ok();
  await tick();
  w.want("a");
  expect(w.asked).toEqual(["a"]);
  expect(w.store.peek("a")).toBe("blob:1");
  w.want("b");
  await tick();
  w.pending.get("b")!.fail();
  await tick();
  expect(w.got.get("b")).toBeNull();
  w.want("b");
  await tick();
  expect(w.asked).toEqual(["a", "b", "b"]);
});

it("lets go of the oldest nobody looks at, never of one that is shown", async () => {
  const w = world({ keep: 1 });
  const read = async (k: string) => {
    const stop = w.want(k);
    await tick();
    w.pending.get(k)!.ok();
    await tick();
    return stop;
  };
  await read("shown");
  (await read("old"))();
  (await read("new"))();
  expect(w.store.peek("shown")).toBeDefined();
  expect(w.alive.has(w.store.peek("shown")!)).toBe(true);
  expect(w.store.peek("old")).toBeUndefined();
});

it("keeps nothing for the next person, not even what is still on its way", async () => {
  const w = world();
  w.want("a");
  await tick();
  w.want("b");
  await tick();
  w.pending.get("a")!.ok();
  await tick();
  w.store.clear();
  w.pending.get("b")!.ok();
  await tick();
  expect(w.alive.size).toBe(0);
  expect(w.got.has("b")).toBe(false);
});

test("told to slow down, it waits and then reads the same picture", async () => {
  const store = pictureStore({ urls: { createObjectURL: () => "blob:1", revokeObjectURL: () => undefined } });
  let tries = 0;
  const got = await new Promise((ready) => {
    store.want("a", async () => {
      if (++tries === 1) throw Object.assign(new Error("slow"), { code: "rate_limited", retryAfterSeconds: 0.01 });
      return new Blob(["x"]);
    }, ready);
  });
  expect([got, tries]).toEqual(["blob:1", 2]);
});
