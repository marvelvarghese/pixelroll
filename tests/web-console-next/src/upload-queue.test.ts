import { UploadQueue, type Sent, type Target, type UploadItem } from "@web-console-next/components/photos/upload-queue";

const TO: Target = { orgId: "org_1", libraryId: "lib_1" };
const file = (name: string, size = 100) => ({ name, size, lastModified: 0 }) as File;
const tick = () => new Promise((r) => setTimeout(r, 0));

function world(atOnce = 2) {
  const going = new Map<string, { ok: (s?: Partial<Sent["asset"]> & { duplicate?: boolean }) => void; fail: (code?: string) => void; tell: (n: number, checking?: boolean) => void; signal: AbortSignal }>();
  const arrived: string[] = [];
  const o = { broken: false };
  const queue = new UploadQueue({
    atOnce,
    arrived: async (i: UploadItem) => {
      if (o.broken) throw Object.assign(new Error("no"), { code: "not_found" });
      arrived.push(i.file.name);
    },
    send: (f, _t, how) =>
      new Promise((resolve, reject) => {
        going.set(f.name, {
          ok: ({ duplicate = false, ...asset } = {}) => resolve({ asset: { id: `ast_${f.name}`, trashedAt: null, ...asset } as Sent["asset"], duplicate }),
          fail: (code) => reject(code ? Object.assign(new Error(code), { code }) : new Error("cut off")),
          tell: (n, checking = false) => how.onProgress({ phase: checking ? "checking" : "sending", bytes: n, uploadId: null }),
          signal: how.signal,
        });
        how.signal.addEventListener("abort", () => reject(how.signal.reason));
      }),
  });
  const states = () => queue.items().map((i) => `${i.file.name} ${i.state}`);
  return { queue, going, arrived, states, o };
}

test("so many at once, the rest in their turn, and each ends as what it was", async () => {
  const w = world();
  w.queue.add(["a", "b", "c", "d"].map((n) => file(n)), TO);
  expect(w.states()).toEqual(["a sending", "b sending", "c waiting", "d waiting"]);
  w.going.get("a")!.ok();
  await tick();
  expect([...w.going.keys()]).toEqual(["a", "b", "c"]);
  w.going.get("b")!.ok({ duplicate: true });
  w.going.get("c")!.ok({ duplicate: true, trashedAt: "2024-01-01T00:00:00.000Z" });
  await tick();
  w.going.get("d")!.fail();
  await tick();
  expect(w.states()).toEqual(["a added", "b already", "c trashed", "d failed"]);
  expect(w.arrived).toEqual(["a", "b"]);
  expect(w.queue.busy()).toBe(false);
  w.queue.restored(["ast_c"]);
  expect(w.states()[2]).toBe("c already");
  expect(w.arrived).toEqual(["a", "b", "c"]);
});

test("what would stop every file stops them all at once, and all are tried again", async () => {
  const w = world(1);
  w.queue.add([file("a"), file("b"), file("c")], TO);
  w.going.get("a")!.fail("no_connections");
  await tick();
  expect(w.states()).toEqual(["a failed", "b failed", "c failed"]);
  expect(w.going.size).toBe(1);
  w.queue.retry();
  expect(w.states()).toEqual(["a sending", "b waiting", "c waiting"]);
  w.going.get("a")!.fail("unsupported_media_type");
  await tick();
  expect(w.states()).toEqual(["a failed", "b sending", "c waiting"]);
});

test("one that did not get into its album has failed, and is tried again", async () => {
  const w = world();
  w.o.broken = true;
  w.queue.add([file("a")], { ...TO, albumId: "alb_1" });
  w.going.get("a")!.ok();
  await tick();
  expect(w.states()).toEqual(["a failed"]);
  w.o.broken = false;
  w.queue.retry();
  w.going.get("a")!.ok({ duplicate: true });
  await tick();
  expect(w.states()).toEqual(["a already"]);
});

test("cancelled is cancelled, whatever comes of it, and the numbers leave it out", async () => {
  const w = world();
  w.queue.add([file("a", 1000), file("b", 1000), file("c", 1000)], TO);
  w.going.get("a")!.tell(1000);
  const [a, b] = w.queue.items();
  w.queue.cancel((i) => i.id === a!.id);
  expect(w.going.get("a")!.signal.aborted).toBe(true);
  w.going.get("a")!.tell(500);
  await tick();
  expect(w.states()).toEqual(["a cancelled", "b sending", "c sending"]);
  expect(w.queue.totals()).toMatchObject({ files: 2, bytes: 2000, sent: 0 });
  w.queue.cancel();
  await tick();
  expect(w.states()).toEqual(["a cancelled", "b cancelled", "c cancelled"]);
  expect(b!.id).not.toBe(a!.id);
  w.queue.add([file("d")], TO);
  expect(w.states()).toEqual(["d sending"]);
});

test("one that arrives although it was cancelled is said to be there; what is done to some leaves the others", async () => {
  const sent: ((s: Sent) => void)[] = [];
  const arrived: string[] = [];
  const queue = new UploadQueue({ atOnce: 1, send: () => new Promise((r) => sent.push(r)), arrived: async (i) => void arrived.push(i.file.name) });
  queue.add([file("a")], { ...TO, slug: "one" });
  queue.add([file("b")], { ...TO, slug: "two" });
  const one = (i: UploadItem) => i.target.slug === "one";
  queue.cancel(one);
  expect(queue.items().map((i) => i.state)).toEqual(["cancelled", "waiting"]);
  expect(queue.totals(one).files).toBe(0);
  sent[0]!({ asset: { id: "ast_a", trashedAt: null } as Sent["asset"], duplicate: false });
  await tick();
  expect(queue.items().map((i) => i.state)).toEqual(["added", "sending"]);
  expect(arrived).toEqual(["a"]);
  queue.clear(one);
  expect(queue.items().map((i) => i.file.name)).toEqual(["b"]);
});

test("a restored photo that does not get into its album says so", async () => {
  const w = world();
  w.queue.add([file("a")], TO);
  w.going.get("a")!.ok({ duplicate: true, trashedAt: "2024-01-01T00:00:00.000Z" });
  await tick();
  w.o.broken = true;
  w.queue.restored(["ast_a"]);
  await tick();
  expect(w.states()).toEqual(["a failed"]);
});

test("those of a library that is locked stop, and can be tried again", async () => {
  const w = world();
  w.queue.add([file("a"), file("b"), file("c"), file("d")], { ...TO, keyId: "k" });
  w.queue.add([file("e")], TO);
  w.queue.stop((i) => i.target.keyId === "k", "library_locked");
  await tick();
  expect(w.states()).toEqual(["a failed", "b failed", "c failed", "d failed", "e sending"]);
  expect(new Set(w.queue.items().map((i) => i.code))).toEqual(new Set(["library_locked", undefined]));
  w.queue.retry();
  expect(w.states()).toEqual(["a sending", "b waiting", "c waiting", "d waiting", "e sending"]);
});

test("one tried again before it had stopped can still be stopped", async () => {
  const going: { signal: AbortSignal; fail: () => void }[] = [];
  const queue = new UploadQueue({ send: (_f, _t, { signal }) => new Promise((_ok, no) => going.push({ signal, fail: () => no(new Error("stopped")) })) });
  queue.add([file("a")], { ...TO, keyId: "k" });
  queue.stop(() => true, "library_locked");
  queue.retry();
  going[0]!.fail();
  await tick();
  queue.stop(() => true, "library_locked");
  expect(going.map((g) => g.signal.aborted)).toEqual([true, true]);
});

test("a file its storage does not take keeps the limit the storage gave, until it is tried again", async () => {
  const no = Object.assign(new Error("no"), { code: "large_upload_unsupported", details: { maxBytes: 2 * 1024 ** 3 } });
  let tries = 0;
  const queue = new UploadQueue({ send: () => (tries++ ? new Promise(() => undefined) : Promise.reject(no)) });
  queue.add([file("film")], TO);
  await tick();
  expect(queue.items()[0]).toMatchObject({ state: "failed", code: "large_upload_unsupported", maxBytes: 2 * 1024 ** 3 });
  queue.retry();
  expect(queue.items()[0]).not.toHaveProperty("maxBytes");
});
