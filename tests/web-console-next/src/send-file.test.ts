import { PixelRollError } from "@saas/sdk";
import { sendWith } from "@web-console-next/components/photos/send-file";
import { UploadQueue, type Progress, type Target } from "@web-console-next/components/photos/upload-queue";

const TO: Target = { orgId: "org_1", libraryId: "lib_1" };
const MB = 1024 * 1024;
const file = (mb: number) => ({ name: "film.mp4", type: "video/mp4", size: mb * MB, lastModified: 0, slice: () => new Blob(["x"]) }) as unknown as File;
const asset = { id: "ast_1", trashedAt: null };
const tick = () => new Promise((r) => setTimeout(r, 0));
const refused = (code: string) => new PixelRollError({ envelope: { code, message: code, details: {} }, status: 409, requestId: "r" } as never);

function world(o: { start?: () => Promise<unknown>; send?: (signal: AbortSignal) => Promise<unknown> } = {}) {
  const asked: string[] = [];
  let got = 0;
  const upload = () => ({ id: "ups_1", state: got >= 100 * MB ? "done" : "open", sizeBytes: 100 * MB, partBytes: 50 * MB, receivedBytes: got, parts: null, direct: false, sendBytes: 50 * MB, duplicate: false, error: null, asset });
  const client = {
    photos: { upload: async () => (asked.push("whole"), { asset, duplicate: false }) },
    photoUploads: {
      start: async () => (asked.push("start"), o.start ? o.start() : { duplicate: false, upload: upload() }),
      send: async (_o: string, _id: string, _at: number, _b: unknown, opts: { signal: AbortSignal }) => {
        asked.push("send");
        if (o.send) await o.send(opts.signal);
        got += 50 * MB;
      },
      get: async () => upload(),
      complete: async () => upload(),
      cancel: async (_o: string, id: string) => void asked.push(`cancel ${id}`),
    },
  };
  return { asked, send: sendWith(client as never, undefined, { checksum: async (_f, _s, on) => (on(5), "a".repeat(40)), known: () => null }) };
}
const how = (seen: Progress[] = [], signal = new AbortController().signal) => ({ signal, onProgress: (p: Progress) => void seen.push({ ...p }) });

test("a small file goes whole, a large one in pieces, and each step is told", async () => {
  const w = world();
  await w.send(file(3), TO, how());
  expect(w.asked).toEqual(["whole"]);
  const seen: Progress[] = [];
  expect(await w.send(file(100), TO, how(seen))).toEqual({ asset, duplicate: false });
  expect(w.asked).toEqual(["whole", "start", "send", "send"]);
  expect(seen[0]).toEqual({ phase: "reading", bytes: 5, uploadId: null });
  expect(seen).toContainEqual({ phase: "sending", bytes: 50 * MB, uploadId: "ups_1" });
  expect(seen.at(-1)!.phase).toBe("checking");
});

test("storage that takes no pieces gets the file whole, if it is not too large for that", async () => {
  const no = () => Promise.reject(refused("large_upload_unsupported"));
  const w = world({ start: no });
  await w.send(file(60), TO, how());
  expect(w.asked).toEqual(["start", "whole"]);
  await expect(w.send(file(100), TO, how())).rejects.toMatchObject({ code: "large_upload_unsupported" });
});

test("one that is given up leaves nothing behind; one that was only stopped stays, to go on with", async () => {
  const waits = (signal: AbortSignal) => new Promise((_ok, no) => signal.addEventListener("abort", () => no(signal.reason)));
  for (const [stop, asked] of [[(q: UploadQueue) => q.cancel(), ["start", "send", "cancel ups_1"]], [(q: UploadQueue) => q.leave(), ["start", "send"]]] as const) {
    const w = world({ send: waits });
    const queue = new UploadQueue({ send: w.send });
    queue.add([file(100)], TO);
    await tick();
    expect(queue.items()[0]).toMatchObject({ state: "sending", uploadId: "ups_1" });
    stop(queue);
    await tick();
    expect(queue.items()[0]!.state).toBe("cancelled");
    expect(w.asked).toEqual(asked);
  }
});
