import { handleMintCredential, handleOAuthAvailable, handleOAuthCallback, handleOAuthStart, handleRevokeCredential } from "@integrations-worker/storage-custody";
import type { ImportSourceManifest, PhotoImport } from "@saas/contracts/photos-imports";
import { LIMITS } from "@photos-worker/imports/bring";
import { movie } from "../../media/src/build";
import { d1 } from "./d1-sqlite";
import { errorCode, pass, restoreGlobals } from "./hub-world";
import { FILES, google, googlePhotos } from "./google-picker";
import { importsWorld, shot } from "./imports-world";

// Choosing in Google Photos, from the sign-in to the photos: the real custody
// code and its OAuth flow, with a Google made from its documentation.

const { small } = LIMITS;
afterEach(() => {
  LIMITS.small = small;
  restoreGlobals();
});
async function world(over: { configured?: boolean } = {}) {
  const w = await importsWorld();
  await w.bucket("a", "primary");
  const g = googlePhotos();
  const platform = d1({ version: 1, migrations: [{ id: "200", path: "200_integrations_storage_credentials/up.sql" }, { id: "210", path: "210_integrations_storage_grants/up.sql" }].map((m) => ({ ...m, context: "integrations", checksum: "", description: "" })) } as never);
  const env = { ENVIRONMENT: "t", PLATFORM_DB: platform, STORAGE_CREDENTIALS_KEY: "ab".repeat(32), PUBLIC_API_URL: "https://api.test", CONSOLE_URL: "https://console.test", ...(over.configured === false ? {} : { GOOGLE_PHOTOS_CLIENT_ID: "id", GOOGLE_PHOTOS_CLIENT_SECRET: "secret" }) } as never;
  const storage = w.env.INTEGRATIONS_WORKER as Fetcher;
  w.env.INTEGRATIONS_WORKER = {
    fetch: async (u: string, init?: RequestInit) => {
      const path = new URL(u).pathname;
      if (path.endsWith("/storage-oauth/available")) return handleOAuthAvailable(env, "r");
      if (path.endsWith("/google-photos/start")) return handleOAuthStart("google-photos", new Request(u, init), env, "r");
      const m = /storage-credentials\/(isc_[0-9a-f]{32})\/(mint|revoke)$/.exec(path);
      const own = m && (await platform.prepare("SELECT id FROM integrations_storage_grants WHERE id = ?").bind(m[1]).first());
      if (!own) return storage.fetch(u, init);
      return m[2] === "mint" ? handleMintCredential(m[1]!, new Request(u, init), env, "r") : handleRevokeCredential(m[1]!, new Request(u, init), env, "r");
    },
  };
  const buckets = globalThis.fetch;
  globalThis.fetch = (async (u: string, init?: RequestInit) => (await google(g, u, init)) ?? buckets(u, init)) as typeof fetch;

  const connect = (actor = "usr_owner") => w.photos("/imports:connect", { method: "POST", body: JSON.stringify({ returnTo: "/orgs/x/import" }), actor });
  /** Signs in as someone and comes back with what the console gets. */
  const signIn = async (actor?: string): Promise<string> => {
    const { url } = ((await (await connect(actor)).json()) as { data: { url: string } }).data;
    const consent = new URL(url);
    expect(consent.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/photospicker.mediaitems.readonly openid email");
    const back = await handleOAuthCallback("google-photos", new Request(`https://api.test/ingress/google-photos/callback?code=c&state=${consent.searchParams.get("state")}`), env, "r");
    const to = new URL(back.headers.get("location")!);
    expect([to.origin, to.pathname]).toEqual(["https://console.test", "/orgs/x/import"]);
    return to.searchParams.get("storageCredential")!;
  };
  const start = (credential: string, actor?: string) => w.photos(`/libraries/${w.libraryId}/imports`, { method: "POST", body: JSON.stringify({ kind: "picker", credential }), ...(actor ? { actor } : {}) });
  const begun = async (): Promise<PhotoImport> => {
    const res = await start(await signIn());
    if (res.status !== 201) throw new Error(await res.text());
    return ((await res.json()) as { data: PhotoImport }).data;
  };
  const finish = async (id: string) => {
    expect([...(await w.work()), ...(await w.run())]).toEqual([]);
    return w.look(id);
  };
  const grants = async () => (await platform.prepare("SELECT status, envelope FROM integrations_storage_grants ORDER BY rowid").all<{ status: string; envelope: string }>()).results;
  return { ...w, g, connect, signIn, start, begun, finish, grants };
}

it("brings what was chosen, once it is chosen, and gives the sign-in back", async () => {
  const w = await world();
  w.g.items.push({ id: "p1", name: "a.jpg", body: shot(1, "2015:01:01 00:00:00") }, { id: "v1", name: "b.MOV", body: movie({ brand: "isom", created: Date.UTC(2022, 1, 3) }), video: true, created: "2022-02-03T00:00:00Z" }, { id: "p2", name: "c.jpg", body: shot(3) });
  w.g.page = 2;
  w.g.hop = true;
  const i = await w.begun();
  expect(i).toMatchObject({ kind: "picker", state: "running", phase: "find", source: { account: "ann@example.com", pickerUrl: "https://photos.google.com/picker/s-1/autoclose" } });
  // Nothing is chosen for a while.
  let looks = 0;
  const { ring } = w.governors;
  w.governors.ring = async () => {
    if (++looks === 20) w.g.chosen = true;
    return ring();
  };
  const done = await w.finish(i.id);
  expect(done).toMatchObject({ state: "done", source: { account: "ann@example.com" }, counts: { found: 3, added: 3 } });
  expect(done.source.pickerUrl).toBeUndefined();
  expect(looks).toBeGreaterThanOrEqual(20);
  // The date is what Google says, for one corrected there too.
  expect(await w.rows("SELECT original_name AS n, mime, datetime(taken_at / 1000, 'unixepoch') AS t FROM photos_asset ORDER BY n")).toEqual([
    { n: "a.jpg", mime: "image/jpeg", t: "2019-03-02 08:00:00" }, { n: "b.MOV", mime: "video/mp4", t: "2022-02-03 00:00:00" }, { n: "c.jpg", mime: "image/jpeg", t: "2019-03-02 08:00:00" },
  ]);
  expect(w.g.ended).toEqual(["s-1"]);
  expect(await w.grants()).toEqual([{ status: "revoked", envelope: "{}" }]);
  expect([...w.g.sentTo].sort()).toEqual([FILES, "photospicker.googleapis.com"].sort());
  // Rows hold no token and no address of a file.
  const kept = JSON.stringify([await w.rows("SELECT * FROM photos_import"), await w.rows("SELECT * FROM photos_import_item")]);
  expect(kept).not.toMatch(/ya29|refresh|googleusercontent/);
  expect(await errorCode(await w.act(i.id, "resume"))).toEqual([409, "conflict"]);
});

it("knows a photo it brought before, whatever bytes Google sends this time", async () => {
  const w = await world();
  w.g.chosen = true;
  w.g.items.push({ id: "p1", name: "a.jpg", body: shot(1) });
  await w.finish((await w.begun()).id);
  w.g.items[0]!.body = shot(2);
  expect((await w.finish((await w.begun()).id)).counts).toMatchObject({ found: 1, added: 0, duplicate: 1 });
});

it.each([true, false])("a large video comes in pieces (a server with ranges: %s)", async (ranges) => {
  LIMITS.small = 50_000;
  const w = await world();
  const body = new Uint8Array(400_000).map((_, i) => (i * 7) & 255);
  body.set(movie({ brand: "isom", created: Date.UTC(2022, 1, 3) }));
  Object.assign(w.g, { chosen: true, ranges });
  w.g.items.push({ id: "v1", name: "long.mp4", body, video: true });
  const { id } = await w.begun();
  expect((await w.finish(id)).counts).toMatchObject({ added: 1, failed: 0 });
  const [a] = await w.rows<{ id: string }>("SELECT id FROM photos_asset");
  expect(Buffer.from(await (await w.photos(`/assets/${a!.id}/original`)).arrayBuffer()).equals(Buffer.from(body))).toBe(true);
});

it("a video Google is still converting is tried again, and a file elsewhere is never asked for with the sign-in", async () => {
  const w = await world();
  w.g.chosen = true;
  w.g.items.push({ id: "v1", name: "b.mp4", body: movie({}), video: true, status: "PROCESSING" }, { id: "p1", name: "a.jpg", body: shot(1), base: "https://evil.test/x" }, { id: "p2", name: "c.jpg", body: shot(2) });
  const { id } = await w.begun();
  const done = await w.finish(id);
  expect(done).toMatchObject({ state: "done", counts: { added: 1, failed: 2 } });
  expect(w.g.sentTo.has("evil.test")).toBe(false);
});

it("ends when nothing is chosen in time, when the selection is gone, and when the permission is taken back", async () => {
  const w = await world();
  const a = await w.begun();
  expect(await w.finish(a.id)).toMatchObject({ state: "failed", problem: "selection_expired", counts: { found: 0 } });
  expect((await w.grants())[0]!.status).toBe("revoked");
  const b = await w.begun();
  w.g.gone = true;
  expect(await w.finish(b.id)).toMatchObject({ state: "failed", problem: "selection_expired" });
  w.g.gone = false;
  const c = await w.begun();
  w.g.revoked = true;
  pass(50 * 60_000);
  expect(await w.finish(c.id)).toMatchObject({ state: "failed", problem: "source_refused" });
});

it("is for the person who signed in, once, and says when this server has no Google client", async () => {
  const w = await world();
  const ref = await w.signIn();
  // Someone else who saw the address the browser came back to.
  expect((await errorCode(await w.start(ref, "usr_viewer")))[0]).toBeGreaterThanOrEqual(400);
  const other = await w.signIn("usr_admin");
  expect(await errorCode(await w.start(other))).toEqual([400, "validation_failed"]);
  expect((await w.start(ref)).status).toBe(201);
  expect(await errorCode(await w.start(ref))).toEqual([409, "credential_in_use"]);
  // A storage connection's credential is no sign-in to Google Photos.
  expect(await errorCode(await w.start(`isc_${"1".padStart(32, "0")}`))).toEqual([400, "validation_failed"]);
  expect(await errorCode(await (await world({ configured: false })).connect())).toEqual([409, "provider_not_configured"]);
});

test("the list of sources says whether Google can be signed in to here, and is whole when that is not known", async () => {
  const picker = async (over?: { configured?: boolean; answer?: () => Promise<Response> }) => {
    const w = await world(over);
    if (over?.answer) w.env.INTEGRATIONS_WORKER = { fetch: over.answer } as never;
    const all = await w.json<ImportSourceManifest[]>("/imports/sources");
    expect(all.filter((s) => s.kind !== "picker").some((s) => "available" in s)).toBe(false);
    return all.find((s) => s.kind === "picker")!.available;
  };
  expect(await picker()).toBe(true);
  expect(await picker({ configured: false })).toBe(false);
  expect(await picker({ answer: () => Promise.reject(new Error("down")) })).toBeUndefined();
  expect(await picker({ answer: async () => new Response("oops", { status: 500 }) })).toBeUndefined();
});
