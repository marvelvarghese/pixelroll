import type { MediaJob, PhotoAssetDetail, PhotosJobs } from "@saas/contracts/photos";
import { route } from "@photos-worker/router";
import { box, bytes, jpeg, movie, sof } from "../../media/src/build";
import { agentWorld } from "./agent-world";
import { errorCode, pass, restoreGlobals } from "./hub-world";
import { MediaRefusal, photosWorld } from "./photos-world";

// What a home agent does with a video too large for Cloudflare's own services
// (PXU-9): it asks for work, reads the video, and hands in a frame and a copy
// that plays. The agent here has the tenant's id and what it was given.

afterEach(restoreGlobals);

const frame = jpeg(sof(1920, 1080));
const hevc = () => {
  const m = movie();
  const at = Buffer.from(m).indexOf("avc1");
  m.set(new TextEncoder().encode("hvc1"), at);
  return m;
};

async function world() {
  const w = await photosWorld();
  await w.connect();
  const db = w.env.DB_IDX_00 as D1Database;
  /** A video PixelRoll believes to be large: what is stored is a few hundred bytes. */
  const large = async (seconds = 2) => {
    const file = movie({ seconds, created: Date.UTC(2023, 4, seconds) });
    const id = await w.add(file, "video/mp4", { "x-pixelroll-filename": "long.mp4" });
    await db.prepare("UPDATE photos_asset SET size_bytes = 300000000 WHERE id = ?").bind(id).run();
    await w.run();
    await db.prepare("UPDATE photos_asset SET size_bytes = ? WHERE id = ?").bind(file.length, id).run();
    return { id, file };
  };
  const ask = (path: string, init: RequestInit = {}, tenant = w.tenantId) =>
    route(new Request(`https://p/v1/internal/tenants/${tenant}/media-jobs${path}`, { method: "POST", ...init, headers: { "x-internal-actor": "home-agent", ...(init.headers as Record<string, string>) } }), w.env as never);
  const claim = async (max = 1) => ((await (await ask(":claim", { body: JSON.stringify({ max }) })).json()) as { data: MediaJob[] }).data;
  const hand = (j: MediaJob, what: "still" | "playback", body: Uint8Array) => ask(`/${j.assetId}/${what}?lease=${j.lease}`, { method: "PUT", body: body as never });
  const say = (j: MediaJob, what: string, more: object = {}) => ask(`/${j.assetId}:${what}`, { body: JSON.stringify({ lease: j.lease, ...more }) });
  const waiting = async () => (await w.json<PhotosJobs>("/jobs")).largeVideos;
  return { ...w, large, ask, claim, hand, say, waiting, db };
}

describe("a video too large for PixelRoll itself", () => {
  it("keeps its icon and plays from its original until an agent comes, and then has a thumbnail and a copy that plays everywhere", async () => {
    const w = await world();
    const { id, file } = await w.large();
    expect(await w.json<PhotoAssetDetail>(`/assets/${id}`)).toMatchObject({ thumbnail: "icon", playback: "original", details: { iconReason: "too_large" } });
    expect(await w.waiting()).toEqual({ waiting: 1, running: 0, failed: 0 });
    const plays = async () => new Uint8Array(await (await w.photos(`/assets/${id}/playback`)).arrayBuffer());
    expect(Buffer.compare(await plays(), file)).toBe(0);

    const [job] = (await w.claim()) as [MediaJob];
    expect(job).toMatchObject({ assetId: id, mime: "video/mp4", sizeBytes: file.length, width: 640, height: 480, durationMs: 2000, wants: ["still", "playback"] });
    expect(await w.claim()).toEqual([]);
    const part = await w.ask(`/${id}/original?lease=${job.lease}`, { method: "GET", headers: { range: "bytes=4-7" } });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, `bytes 4-7/${file.length}`, "ftyp"]);

    expect(await errorCode(await w.say(job, "complete"))).toEqual([409, "incomplete"]);
    expect((await w.hand(job, "still", frame)).status).toBe(200);
    const small = movie({ seconds: 2, created: 0 });
    expect((await w.hand(job, "playback", small)).status).toBe(200);
    expect((await w.say(job, "complete")).status).toBe(200);
    expect(await w.json<PhotoAssetDetail>(`/assets/${id}`)).toMatchObject({ thumbnail: "ready", playback: "preview", details: { iconReason: null } });
    expect(await (await w.photos(`/assets/${id}/thumbnail`)).text()).toBe("webp 250");
    expect(Buffer.compare(await plays(), small)).toBe(0);
    expect(await w.waiting()).toEqual({ waiting: 0, running: 0, failed: 0 });
    // The pipeline is not asked again, and what was made is on the person's storage.
    expect([...w.s3.objects.keys()].filter((k) => k.includes(`.photos/${id}/`))).toHaveLength(3);
  });

  it("goes to one agent at a time, and to another when the first says no more", async () => {
    const w = await world();
    await w.large();
    const [a, b] = await Promise.all([w.claim(), w.claim()]);
    expect(a.length + b.length).toBe(1);
    const [first] = [...a, ...b] as [MediaJob];
    pass(14 * 60_000);
    expect((await w.say(first, "extend")).status).toBe(200);
    pass(14 * 60_000);
    expect(await w.claim()).toEqual([]);
    pass(2 * 60_000);
    const [second] = (await w.claim()) as [MediaJob];
    expect(second.lease).not.toBe(first.lease);
    for (const res of [await w.hand(first, "still", frame), await w.say(first, "complete"), await w.say(first, "fail"), await w.ask(`/${first.assetId}/original?lease=${first.lease}`, { method: "GET" })]) {
      expect(await errorCode(res)).toEqual([409, "lease_lost"]);
    }
    expect((await w.hand(second, "still", frame)).status).toBe(200);
  });

  it("is given up after five tries, or at once when the agent says so, and can be tried again by a person", async () => {
    const w = await world();
    await w.large(2);
    for (let i = 0; i < 5; i++) {
      const [job] = (await w.claim()) as [MediaJob];
      expect(await (await w.say(job, "fail", { reason: "ffmpeg_1" })).json()).toMatchObject({ data: { again: i < 4 } });
    }
    expect(await w.claim()).toEqual([]);
    expect(await w.waiting()).toEqual({ waiting: 0, running: 0, failed: 1 });
    expect(await w.post("/jobs:retry", {})).toMatchObject({ started: 1 });
    const [job] = (await w.claim()) as [MediaJob];
    await w.say(job, "fail", { final: true, reason: "https://secret.example/path" });
    expect(await w.db.prepare("SELECT state, reason FROM photos_media_job").first()).toEqual({ state: "failed", reason: "agent_failed" });
    // An agent that dies every time.
    await w.post("/jobs:retry", {});
    for (let i = 0; i < 5; i++) (expect(await w.claim()).toHaveLength(1), pass(16 * 60_000));
    expect(await w.claim()).toEqual([]);
    expect(await w.waiting()).toEqual({ waiting: 0, running: 0, failed: 1 });
  });

  it("takes only a picture that opens, and only a video browsers play", async () => {
    const w = await world();
    const { id } = await w.large();
    const [job] = (await w.claim()) as [MediaJob];
    for (const [what, body] of [["still", movie()], ["still", new TextEncoder().encode("<svg onload=alert(1)>padding")], ["playback", frame], ["playback", hevc()], ["playback", bytes(box("ftyp", "isom", [0, 0, 0, 0]), box("moov"))]] as const) {
      expect(await errorCode(await w.hand(job, what, body))).toEqual([415, "unsupported_media_type"]);
    }
    // A track of GPS readings, as action cameras write them.
    const telemetry = movie();
    telemetry.set(new TextEncoder().encode("meta"), Buffer.from(telemetry).indexOf("vide"));
    expect(await errorCode(await w.hand(job, "playback", telemetry))).toEqual([415, "unsupported_media_type"]);
    w.trouble.images = new MediaRefusal(9412);
    expect(await errorCode(await w.hand(job, "still", frame))).toEqual([415, "unsupported_media_type"]);
    w.trouble.images = undefined;
    expect(await errorCode(await w.ask(`/${id}/still?lease=${job.lease}`, { method: "PUT", headers: { "content-length": String(21 * 1024 * 1024) }, body: "x" }))).toEqual([413, "payload_too_large"]);
    expect(await w.json<PhotoAssetDetail>(`/assets/${id}`)).toMatchObject({ thumbnail: "icon", playback: "original" });
  });

  it("shows nobody where a video was taken, wherever in the file an agent left it", async () => {
    const w = await world();
    const { id } = await w.large();
    const [job] = (await w.claim()) as [MediaJob];
    const place = "+48.8577+002.295/";
    const located = bytes(
      movie({ extra: [box("udta", box("\u00a9xyz", [0, 17, 0x15, 0xc7], place)), box("meta", box("keys", `location${place}`)), box("uuid", new Uint8Array(16), `<x:xmpmeta exif:GPSLatitude="${place}"/>`)] }),
      box("uuid", new Uint8Array(16), place),
      box("meta", place),
      box("abcd", place),
    );
    expect(Buffer.from(located).includes(place)).toBe(true);
    expect((await w.hand(job, "playback", located)).status).toBe(200);
    const shown = Buffer.from(await (await w.photos(`/assets/${id}/playback`)).arrayBuffer());
    expect([shown.byteLength, shown.includes("48.8577"), shown.includes("GPS"), shown.includes("location")]).toEqual([located.byteLength, false, false, false]);
  });

  it("does not wait behind videos in the trash", async () => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 1; i <= 13; i++) ids.push((await w.large(i)).id);
    for (const id of ids.slice(0, 12)) await w.db.prepare("UPDATE photos_asset SET trashed_at = 1 WHERE id = ?").bind(id).run();
    expect((await w.claim()).map((j) => j.assetId)).toEqual([ids[12]]);
    expect(await w.claim()).toEqual([]);
    await w.db.prepare("UPDATE photos_asset SET trashed_at = NULL WHERE id = ?").bind(ids[3]!).run();
    expect((await w.claim()).map((j) => j.assetId)).toEqual([ids[3]]);
  });

  it.each([["in the same millisecond as the claim", 0], ["by a clock that is ahead", 60_000]])("does not wait behind them when its job was written %s", async (_n, ahead) => {
    const w = await world();
    const ids: string[] = [];
    for (let i = 1; i <= 13; i++) ids.push((await w.large(i)).id);
    for (const id of ids.slice(0, 12)) await w.db.prepare("UPDATE photos_asset SET trashed_at = 1 WHERE id = ?").bind(id).run();
    const now = Date.now();
    Date.now = () => now;
    await w.db.prepare("UPDATE photos_media_job SET updated_at = ? WHERE asset_id = ?").bind(now + ahead, ids[12]!).run();
    expect((await w.claim()).map((j) => j.assetId)).toEqual([ids[12]]);
    expect(await w.claim()).toEqual([]);
  });

  it("leaves no files of a video that was deleted while they were being stored", async () => {
    const w = await world();
    const { id } = await w.large();
    const [job] = (await w.claim()) as [MediaJob];
    const hub = w.env.STORAGE_HUB_WORKER as { fetch: (u: string, i?: RequestInit) => Promise<Response> };
    const real = hub.fetch;
    let erased = false;
    hub.fetch = async (u, i) => {
      const res = await real(u, i);
      if (i?.method === "PUT" && !erased) {
        erased = true;
        await w.photos("/assets", { method: "DELETE", body: JSON.stringify({ ids: [id], force: true }) });
        for (const t of ["photos_media_job", "photos_asset_media", "photos_asset_folder", "photos_job", "photos_replica"]) await w.db.prepare(`DELETE FROM ${t} WHERE asset_id = ?`).bind(id).run();
        await w.db.prepare("DELETE FROM photos_asset WHERE id = ?").bind(id).run();
      }
      return res;
    };
    expect(await errorCode(await w.hand(job, "still", frame))).toEqual([409, "lease_lost"]);
    const queued = (await w.db.prepare("SELECT path FROM photos_file_delete").all<{ path: string }>()).results.map((r) => r.path);
    for (const k of [...w.s3.objects.keys()].filter((k) => k.includes(`.photos/${id}/`))) expect(queued).toContain(k);
    expect(queued.length).toBeGreaterThan(0);
  });

  it("is nobody's job once the video is in the trash or replaced", async () => {
    const w = await world();
    const { id } = await w.large();
    const [job] = (await w.claim()) as [MediaJob];
    await w.db.prepare("UPDATE photos_asset SET trashed_at = 1 WHERE id = ?").bind(id).run();
    expect(await errorCode(await w.hand(job, "still", frame))).toEqual([409, "lease_lost"]);
    pass(16 * 60_000);
    expect(await w.claim()).toEqual([]);
    await w.db.prepare("UPDATE photos_asset SET trashed_at = NULL, pipeline_state = 'pending' WHERE id = ?").bind(id).run();
    expect(await w.claim()).toEqual([]);
  });

  it("is for our own Workers, and one tenant's agent has no other tenant's jobs", async () => {
    const w = await world();
    const { id } = await w.large();
    const bare = await route(new Request(`https://p/v1/internal/tenants/${w.tenantId}/media-jobs:claim`, { method: "POST", headers: { "x-actor-subject-id": "usr_owner" } }), w.env as never);
    expect(bare.status).toBe(401);
    const [job] = (await w.claim()) as [MediaJob];
    const other = await w.photos("/tenants", { method: "POST", org: "org_688df0a755204f96a6bf0da326e9daa0" });
    expect(other.status).toBeLessThan(300);
    const { id: theirs } = (await (w.control.prepare("SELECT id FROM photos_tenant WHERE id <> ?").bind(w.tenantId).first<{ id: string }>()))!;
    expect(await errorCode(await w.ask(`/${id}/original?lease=${job.lease}`, { method: "GET" }, theirs))).toEqual([409, "lease_lost"]);
    expect(((await (await w.ask(":claim", { body: "{}" }, theirs)).json()) as { data: unknown[] }).data).toEqual([]);
  });
});

describe("the agent that has a job", () => {
  it("can do nothing more with it once it is revoked, bytes that are on their way included", async () => {
    const w = await agentWorld(await world());
    const a = await w.pair();
    const { id } = await w.large();
    const [job] = (await w.claim()) as [MediaJob];
    const as = (path: string, init: RequestInit & { duplex?: "half" }) => w.ask(`/${id}/${path}?lease=${job.lease}`, { ...init, headers: { "x-agent-id": a.agentId } });
    expect((await as("still", { method: "PUT", body: frame as never })).status).toBe(200);

    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({ start: (ctl) => void (end = () => (ctl.enqueue(movie({ seconds: 2, created: 0 })), ctl.close())) });
    const put = as("playback", { method: "PUT", body, duplex: "half" });
    const original = await as("original", { method: "GET" });
    await w.call(`/storage/agents/${a.agentId}`, "DELETE");
    end();
    expect(await errorCode(await put)).toEqual([409, "lease_lost"]);
    pass(30_000);
    await expect(original.arrayBuffer()).rejects.toBeDefined();
    expect((await w.json<PhotoAssetDetail>(`/assets/${id}`)).playback).toBe("original");
  });

  it("uses up no try for what its machine is short of", async () => {
    const w = await world();
    await w.large();
    for (let i = 0; i < 7; i++) {
      const [job] = (await w.claim()) as [MediaJob];
      await w.say(job, "fail", { reason: i % 2 ? "disk_full" : "ffmpeg_missing" });
    }
    expect(await w.waiting()).toEqual({ waiting: 1, running: 0, failed: 0 });
    for (let i = 0; i < 5; i++) await w.say(((await w.claim()) as [MediaJob])[0], "fail", { reason: "transcode_failed" });
    expect(await w.waiting()).toEqual({ waiting: 0, running: 0, failed: 1 });
  });

  it("cannot fill our memory with a body that does not say how long it is", async () => {
    const w = await world();
    const { id } = await w.large();
    const [job] = (await w.claim()) as [MediaJob];
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull: (ctl) => void (sent += 1, ctl.enqueue(new Uint8Array(1024 * 1024))) });
    expect((await w.ask(`/${id}/still?lease=${job.lease}`, { method: "PUT", body, duplex: "half" } as RequestInit)).status).toBe(413);
    expect(sent).toBeLessThan(30);
  });
});
