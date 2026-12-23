import { AdapterError, HomeAgentAdapter, type HomeAgentAnswer } from "@saas/storage-adapters";
import { conformanceChecks, sampleBytes } from "@saas/storage-adapters/conformance";
import { fakeHomeAgent } from "./fakes/home-agent";

const MB = 1024 * 1024;
const world = (rootPath = "pixelroll") => {
  const h = fakeHomeAgent();
  return { ...h, a: new HomeAgentAdapter({ link: h.link, folder: "nas", rootPath }) };
};
const failure = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  if (!(err instanceof AdapterError)) throw new Error(`expected an AdapterError, got ${String(err)}`);
  return err;
};

describe("conformance (fake agent)", () => {
  const h = fakeHomeAgent();
  const a = new HomeAgentAdapter({ link: h.link, folder: "nas", rootPath: "pixelroll" });
  const denied = new HomeAgentAdapter({ link: { work: async () => ({ ok: false, code: "revoked", message: "the agent was revoked" }) }, folder: "nas" });
  it.each(conformanceChecks(a, { denied }).map((c) => [c.name, c] as const))("%s", (_n, c) => c.run());
  it("left nothing behind", () => expect([h.files.size, h.parts.size]).toEqual([0, 0]));
});

describe("a machine at home", () => {
  it("is unavailable when it is away, and its files are never said to be gone", async () => {
    const { a, state } = world();
    const { path } = await a.put("x", sampleBytes(10), "image/jpeg");
    state.away = true;
    for (const p of [a.head(path), a.get(path), a.find("x"), a.list(), a.move(path, "y"), a.delete(path), a.quota(), a.put("x", sampleBytes(1), "image/jpeg")]) expect((await failure(p)).code).toBe("unavailable");
  });

  it("reads a large file in pieces, one ahead", async () => {
    const { a, state } = world();
    const body = sampleBytes(20 * MB + 5);
    const { path } = await a.put("v.mp4", body, "video/mp4");
    state.asked.length = 0;
    const res = (await a.get(path))!;
    expect(res.headers.get("content-length")).toBe(String(body.byteLength));
    expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true);
    expect(state.asked).toEqual(["file.read", "file.read", "file.read"]);
    const some = (await a.get(path, { range: { offset: 7 * MB, length: 9 * MB } }))!;
    expect([some.status, Buffer.from(await some.arrayBuffer()).equals(body.subarray(7 * MB, 16 * MB))]).toEqual([206, true]);
    expect((await failure(a.get(path, { range: { offset: body.byteLength } }))).code).toBe("invalid");
  });

  it("goes on reading after a short cut, and stops when the file changed", async () => {
    const { a, state, files } = world();
    const body = sampleBytes(17 * MB);
    const { path } = await a.put("v.mp4", body, "video/mp4");
    let cuts = 2;
    state.mangle = (_op, r) => (state.asked.length > 2 && cuts-- > 0 ? { ok: false, code: "unavailable", message: "cut" } : r);
    expect(Buffer.from(await (await a.get(path))!.arrayBuffer()).equals(body)).toBe(true);
    state.mangle = null;
    const res = (await a.get(path))!;
    files.get(path)!.modifiedAt++;
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it("reads no more than it asked for, however much is offered", async () => {
    let sent = 0;
    const bytes = () => new ReadableStream<Uint8Array>({ pull: (ctl) => void (sent += 1, ctl.enqueue(new Uint8Array(1024))) });
    const liar = new HomeAgentAdapter({ link: { work: async () => ({ ok: true, bytes: bytes(), sha256: null, value: { size: 10, modifiedAt: 1 } }) }, folder: "nas" });
    await expect(liar.get("x", { range: { offset: 0, length: 10 } })).rejects.toMatchObject({ code: "unavailable" });
    expect(sent).toBeLessThan(5);
  });

  it("does not believe what makes no sense", async () => {
    const { a, state, files } = world();
    const { path } = await a.put("x", sampleBytes(100), "image/jpeg");
    const lies: [string, (r: HomeAgentAnswer) => HomeAgentAnswer, () => Promise<unknown>][] = [
      ["other bytes", (r) => ("bytes" in r ? { ...r, bytes: new Blob([sampleBytes(100, 9)]).stream() } : r), () => a.get(path)],
      ["fewer bytes", (r) => ("bytes" in r ? { ...r, bytes: new Blob([sampleBytes(50)]).stream() } : r), () => a.get(path)],
      ["no bytes", () => ({ ok: true, value: {} }), () => a.get(path)],
      ["a negative size", () => ({ ok: true, value: { size: -1, modifiedAt: 0 } }), () => a.head(path)],
      ["nothing", () => ({ ok: true, value: null }), () => a.head(path)],
      ["another checksum", () => ({ ok: true, value: { size: 100, modifiedAt: 0, sha256: "0".repeat(64) } }), () => a.put("y", sampleBytes(100), "image/jpeg")],
      ["a file outside", () => ({ ok: true, value: { entries: [{ path: "private/diary", size: 1, modifiedAt: 0 }], cursor: null } }), () => a.list()],
      ["no list", () => ({ ok: true, value: { entries: 5 } }), () => a.list()],
      ["a page without an end", () => ({ ok: true, value: { entries: [], cursor: "x" } }), () => a.list()],
      ["a strange upload", () => ({ ok: true, value: { part: "../../x" } }), () => a.startUpload("z", { sizeBytes: 1, contentType: "x" })],
      ["a code of its own", () => ({ ok: false, code: "whatever", message: "x" }), () => a.head(path)],
    ];
    for (const [what, lie, ask] of lies) {
      state.mangle = (_op, r) => lie(r);
      expect([what, (await failure(ask())).code]).toEqual([what, "unavailable"]);
    }
    expect(files.has(path)).toBe(true);
  });

  it("keeps to its place in the folder", async () => {
    const { a, state } = world("photos/pixelroll");
    for (const path of ["other/x", "photos/x", "photos/pixelroll", "photos/pixelroll/../x", "/etc/passwd"]) expect((await failure(a.head(path))).code).toBe("invalid");
    expect((await failure(a.delete("photos/other"))).code).toBe("invalid");
    expect(state.asked).toEqual([]);
    expect(() => new HomeAgentAdapter({ link: { work: async () => ({ ok: true, value: null }) }, folder: "nas", rootPath: "a/../b" })).toThrow();
  });

  it("moves a file by name, and never onto another", async () => {
    const { a } = world();
    const x = await a.put("a/x", sampleBytes(10), "image/jpeg");
    await a.put("b/y", sampleBytes(20), "image/jpeg");
    expect((await failure(a.move(x.path, "b/y"))).code).toBe("conflict");
    expect(await a.move(x.path, "b/x")).toMatchObject({ path: "pixelroll/b/x", sizeBytes: 10, providerChecksum: x.providerChecksum });
    expect(await a.move(x.path, "b/z")).toBeNull();
  });
});
