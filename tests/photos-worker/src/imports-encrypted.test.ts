import type { PhotoImport } from "@saas/contracts/photos-imports";
import { contextForTenant, indexScope } from "@saas/photos-db";
import { deleteFiles, erase } from "@photos-worker/trash";
import { errorCode, restoreGlobals } from "./hub-world";
import { immichWorld, KEY, type ImmichWorld } from "./immich-source";
import { liveClip, liveStill, shot } from "./imports-world";
import { zipOf } from "./takeout-zip";

// An encrypted library takes only what an app encrypted, and an import cannot do
// that: it is refused before anything is read, and stops when the library
// becomes one meanwhile. No readable photo is left in it, and a person's own
// files are not touched, whatever PixelRoll takes back.

afterEach(restoreGlobals);

async function world() {
  const w = await immichWorld();
  const a = await w.bucket("a", "primary");
  for (const n of [1, 2, 3]) w.put("a", `x/${n}.jpg`, shot(n));
  w.put("a", "z/t.zip", zipOf([{ name: "Takeout/Google Photos/Photos from 2019/9.jpg", body: shot(9) }]));
  w.server.add({ n: 11, name: "11.jpg", body: shot(11) }, { n: 13, name: "13.jpg", body: liveStill("X"), clip: 14 }, { n: 14, name: "13.mov", body: liveClip("X"), visibility: "hidden" });
  /** As if another request had made it so a moment ago. */
  const encrypt = () => w.control.prepare("INSERT INTO photos_library_encryption (library_id, tenant_id, key_id, key_check, kdf, wrapped_key, created_by, created_at, updated_at) VALUES (?, ?, ?, 'c', '{}', 'w', 'usr_owner', 0, 0)").bind(w.libraryId, w.tenantId, "a".repeat(16)).run();
  const starts = {
    folder: () => w.begin(a.id, "x"),
    takeout: () => w.photos(`/libraries/${w.libraryId}/imports`, { method: "POST", body: JSON.stringify({ kind: "takeout", connectionId: a.id, folder: "z" }) }),
    immich: () => w.start(),
  };
  return { ...w, a, encrypt, starts, before: w.theirs("a") };
}
const KINDS = ["folder", "takeout", "immich"] as const;
const begun = async (res: Response) => ((await res.json()) as { data: PhotoImport }).data.id;
const own = (w: ImmichWorld) => w.originals("a").filter((k) => /ast_/.test(k));

it("is refused before anything is read, at the start and when it is taken up again", async () => {
  const w = await world();
  const { id } = await w.imported();
  await w.encrypt();
  w.server.calls.length = 0;
  for (const k of KINDS) expect([k, ...(await errorCode(await w.starts[k]()))]).toEqual([k, 409, "encryption_required"]);
  expect(await errorCode(await w.photos(`/libraries/${w.libraryId}/imports:check`, { method: "POST", body: JSON.stringify({ kind: "immich", url: "https://immich.test", apiKey: KEY }) }))).toEqual([409, "encryption_required"]);
  expect(await errorCode(await w.resume(id, KEY))).toEqual([409, "encryption_required"]);
  expect(w.server.calls).toEqual([]);
});

it.each(KINDS)("%s: stops at the next step when the library has become one", async (kind) => {
  const w = await world();
  const id = await begun(await w.starts[kind]());
  await w.encrypt();
  expect(await w.work()).toEqual([]);
  expect(await w.look(id)).toMatchObject({ state: "failed", problem: "encryption_required", counts: { found: 0, added: 0 } });
  expect(await w.rows("SELECT id FROM photos_asset")).toEqual([]);
});

it.each(KINDS)("%s: keeps nothing of a file that was on its way at that moment", async (kind) => {
  const w = await world();
  const id = await begun(await w.starts[kind]());
  let done = false;
  let clip = kind !== "immich";
  // A photo is being read, or just written: the check at the start of the step is behind us.
  w.hook.before = async (host, method, key) => {
    const now = kind === "folder" ? method === "GET" && key.endsWith("x/2.jpg") : clip && method === "PUT" && /ast_\w+\.jpg$/.test(key);
    // Of a live photo the still, whose video is a photo here already.
    clip ||= method === "PUT" && key.endsWith(".mov");
    if (now && !done) {
      done = true;
      await w.encrypt();
    }
  };
  expect(await w.work()).toEqual([]);
  expect(done).toBe(true);
  w.hook.before = undefined;
  const { state, problem, counts } = await w.look(id);
  expect([state, problem, counts.failed]).toEqual(["failed", "encryption_required", 0]);
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  const s = indexScope(w.env as never, ctx);
  await deleteFiles(w.env as never, ctx, s, 100, "r");
  // What was added before that moment is for the sweep of such libraries (encryption.ts); each has its file.
  const kept = await w.rows<{ id: string; motion: string | null }>("SELECT a.id, m.motion_asset_id AS motion FROM photos_asset a LEFT JOIN photos_asset_media m ON m.asset_id = a.id");
  expect(kept.length).toBe(counts.added);
  if (kind !== "folder") expect(own(w)).toHaveLength(kept.length);
  if (kind === "immich") expect(await w.rows("SELECT visibility AS v FROM photos_asset WHERE original_name = '13.mov'")).toEqual([{ v: "timeline" }]);
  expect(kept.every((k) => k.motion === null)).toBe(true);
  expect(w.theirs("a")).toEqual(w.before);
});

it("a photo that should not have been taken goes, and its file, if it is the person's own, stays", async () => {
  const w = await world();
  const { id } = await w.bring(w.a.id, "x");
  const mine = await w.add(shot("ours"), "image/jpeg");
  await w.run();
  const adopted = (await w.items(id)).map((i) => i.assetId!);
  const ctx = (await contextForTenant(w.env as never, w.tenantId, "test"))!;
  const s = indexScope(w.env as never, ctx);
  expect(await erase(w.env as never, ctx, s, [...adopted, mine], "r", undefined, undefined, { unwanted: true })).toHaveLength(4);
  // The one PixelRoll wrote is noted, and what it made of all of them; none of the person's is.
  const noted = (await w.rows<{ path: string }>("SELECT path FROM photos_file_delete")).map((r) => r.path);
  expect(noted.filter((p) => !p.includes(".photos/"))).toEqual([expect.stringContaining(mine)]);
  await deleteFiles(w.env as never, ctx, s, 100, "r");
  expect(w.on("a").filter((k) => k.includes("ast_"))).toEqual([]);
  expect(w.theirs("a")).toEqual(w.before);
});
