import type { StorageConnection, StorageConnectionDetail, StorageHealth, StorageProviderManifest } from "@saas/contracts/photos";
import type { Rebalance, ScrubRun } from "@saas/contracts/placement";
import { drainBlocker, drainOf, fileLimit, findOptions, inFilter, poolProblems, poolSpace, erasedText, rebalanceText, removedText, removeText, roleChange, safetyOf, scrubText, standOf, storageOptions, waitingBy } from "@web-console-next/components/photos/storage";
import { canManage, loadProblem } from "@web-console-next/components/photos/problems";

const con = (over: Partial<StorageConnection> = {}) => ({ id: "a", label: "A", role: "primary", state: "active", mode: "rw", capBytes: null, quotaUsed: null, quotaTotal: null, usedBytes: null, ...over }) as StorageConnection;
const health = (lastCopy: number, underReplicated: number, lost: number): Pick<StorageHealth, "replicas"> => ({ replicas: { lastCopy, underReplicated, lost } });

describe("how safe the photos are", () => {
  it("shows the API's own numbers", () => {
    expect(safetyOf(health(3, 5, 1), null)).toMatchObject({ lastCopy: 3, missing: 5, lost: 1 });
  });
  it("does not call them safe when they could not be counted", () => {
    for (const all of [null, [], [con(), con({ role: "backup" })]]) expect(safetyOf({ replicas: null }, all)).toMatchObject({ unknown: true, tone: "warning", text: expect.stringContaining("Could not check") });
    expect(safetyOf(health(0, 0, 0), [])).not.toHaveProperty("unknown");
  });
  it("speaks of the worst first", () => {
    expect(safetyOf(health(3, 5, 1), null)).toMatchObject({ tone: "destructive", text: "1 photo has no good copy that PixelRoll can reach." });
    expect(safetyOf(health(3, 5, 0), null)).toMatchObject({ tone: "destructive", text: expect.stringContaining("copied first") });
    expect(safetyOf(health(0, 5, 0), null)).toMatchObject({ tone: "warning" });
    expect(safetyOf(health(0, 0, 0), [con(), con({ role: "backup" })])).toMatchObject({ tone: "success" });
  });
  it("does not call one copy safe because no more were asked for", () => {
    expect(safetyOf(health(0, 0, 0), [con()])).toMatchObject({ tone: "warning", text: expect.stringContaining("Add a backup") });
    expect(safetyOf(health(0, 0, 0), [con(), con({ role: "backup", state: "draining" })]).tone).toBe("warning");
  });
});

it("lists why photos wait, the ones that need a person first, and counts a reason it does not know", () => {
  expect(waitingBy({ copy_wanted: 4, connections_full: 2, check: 0, solar_flare: 1 }).map((w) => [w.reason, w.count, w.needsYou])).toEqual([["connections_full", 2, true], ["copy_wanted", 4, false], ["solar_flare", 1, false]]);
});

describe("emptying a connection", () => {
  const d = (copies: number, left: number) => drainOf({ startedAt: "", finishedAt: null, copies, left, waiting: {} });
  it("says how far it is", () => {
    expect(d(200, 50)).toEqual({ done: false, share: 0.75, text: "150 of 200 files moved, 50 to go." });
    expect(d(200, 0)).toMatchObject({ done: true, share: 1 });
    // One more landed just before.
    expect(d(2, 3)).toMatchObject({ share: 0, text: "0 of 3 files moved, 3 to go." });
  });
  it("needs somewhere for the photos to go, and another primary", () => {
    const [a, b] = [con(), con({ id: "b", role: "backup" })];
    expect(drainBlocker(a, [a])).toMatch(/no other connection/);
    expect(drainBlocker(b, [con({ mode: "ro" }), b])).toMatch(/no other connection/);
    expect(drainBlocker(a, [a, b])).toMatch(/only primary/);
    expect(drainBlocker(b, [a, b])).toBeNull();
    expect(drainBlocker(a, [a, b, con({ id: "c" })])).toBeNull();
  });
  it("tells what stays behind when it is removed", () => {
    const c = { ...con(), trash: { days: 7, files: 2, bytes: 2048 } } as StorageConnectionDetail;
    expect(removeText(c)).toMatch(/2 files of deleted photos \(2\.0 KB\).*stay in your account/);
    expect(removeText({ ...c, trash: { days: 7, files: 0, bytes: 0 } })).not.toMatch(/trash/);
    expect(removedText("NAS", { files: 1, bytes: 1024 })).toMatch(/1 file of deleted photos.*stay/);
    expect(removedText("NAS", { files: 0, bytes: 0 })).toBe("NAS was removed.");
  });
  it("tells how long the files of deleted photos are kept", () => {
    expect(erasedText(30)).toMatch(/\.photos\/trash.*within 30 days/);
    expect(erasedText(1)).toMatch(/within 1 day\./);
    expect(erasedText(0)).toMatch(/at once/);
    expect(erasedText(null)).toMatch(/90 at most/);
  });
});

it("says what another role does to the photos that are there", () => {
  const c = { ...con({ role: "backup" }), copies: 12 } as StorageConnectionDetail;
  expect(roleChange(c, "backup")).toBeNull();
  expect(roleChange(c, "spare")).toMatch(/12 files on it are given up/);
  expect(roleChange(c, "primary")).toMatch(/no longer holds a copy of every photo/);
  expect(roleChange({ ...c, role: "spare" }, "backup")).toMatch(/copying every photo/);
});

it("adds up a pool's space only when every limit is known", () => {
  expect(poolSpace([con({ capBytes: 4096, usedBytes: 1024 }), con({ quotaTotal: 4096, quotaUsed: 1024 })])).toEqual({ text: "2.0 KB of 8.0 KB", share: 0.25 });
  expect(poolSpace([con({ capBytes: 4096, usedBytes: 1024 }), con({ usedBytes: 1024 })])).toEqual({ text: "2.0 KB used", share: null });
  expect(poolProblems({ name: " ", strategy: "balance", connectionIds: [] })).toEqual({ name: "Enter a name.", connectionIds: "Choose at least one connection." });
});

describe("what is going on, in words", () => {
  const names = { pool: () => "Ours", connection: () => "NAS" };
  const r = (over: Partial<Rebalance>): Rebalance => ({ id: "rbl", reason: "asked", poolId: null, connectionId: null, state: "running", planned: 0, moved: 0, bytes: 0, startedAt: "", finishedAt: null, ...over });
  it("rebalancing", () => {
    expect(rebalanceText(r({}), names)).toEqual({ title: "Rebalancing everything", detail: "Looking for copies to move." });
    expect(rebalanceText(r({ reason: "high_water", connectionId: "c", planned: 4, moved: 1, bytes: 1024 }), names)).toEqual({ title: "Making room on NAS", detail: "1 of 4 copies moved (1.0 KB) so far." });
    expect(rebalanceText(r({ poolId: "p", state: "done" }), names)).toEqual({ title: "Rebalancing Ours", detail: "Nothing had to move." });
  });
  const s = (over: Partial<ScrubRun>): ScrubRun => ({ id: "scr", kind: "full", reason: "scheduled", connectionId: null, startedAt: "", finishedAt: "x", checked: 1200, ok: 0, missing: 0, mismatch: 0, errors: 0, repaired: 0, ...over });
  it.each<[Partial<ScrubRun>, string, string]>([
    [{}, "All good", "1,200 copies checked."],
    [{ missing: 2, mismatch: 1, repaired: 1 }, "2 to repair", "1,200 copies checked, 2 missing, 1 damaged, 1 repaired."],
    [{ missing: 2, repaired: 2 }, "Repaired", "1,200 copies checked, 2 missing, 2 repaired."],
    [{ errors: 3 }, "Incomplete", "1,200 copies checked, 3 could not be checked."],
    [{ finishedAt: null }, "Running", "1,200 copies checked."],
  ])("a check: %j", (over, badge, detail) => expect(scrubText(s(over), () => "NAS")).toMatchObject({ badge, detail }));
});

it("offers each service by the name people know it by", () => {
  const all = storageOptions([
    { id: "google-drive", displayName: "Google Drive", connect: "oauth", presets: [] },
    { id: "s3-compatible", displayName: "S3-compatible bucket", connect: "keys", presets: [{ id: "r2", label: "Cloudflare R2" }, { id: "minio", label: "MinIO" }, { id: "other", label: "Other" }] },
    { id: "webdav", displayName: "WebDAV", connect: "keys", presets: [{ id: "nextcloud", label: "Nextcloud" }, { id: "other", label: "Other" }] },
  ] as unknown as StorageProviderManifest[]);
  expect(all.map((o) => [o.id, o.name, o.group])).toEqual([
    ["google-drive", "Google Drive", "drive"],
    ["s3-compatible.r2", "Cloudflare R2", "cloud"],
    ["s3-compatible.minio", "MinIO", "own"],
    ["s3-compatible.other", "Another S3-compatible service", "own"],
    ["webdav.nextcloud", "Nextcloud", "own"],
    ["webdav.other", "Another WebDAV server", "own"],
  ]);
  expect(findOptions(all, " cloud").map((o) => o.name)).toEqual(["Cloudflare R2", "Nextcloud"]);
  expect(findOptions(all, "s3").length).toBe(3);
});

it("filters transfers, and each is in one filter besides all", () => {
  for (const state of ["queued", "running", "failed", "done", "canceled"] as const) expect((["going", "failed", "done"] as const).filter((f) => inFilter({ state }, f))).toHaveLength(1);
});

it("offers a retry only where one may help", () => {
  expect(loadProblem({ code: "network_error", message: "" }, "the pools")).toMatchObject({ title: "Could not load the pools", retry: true });
  expect(loadProblem({ code: "forbidden", message: "" }, "the pools").retry).toBe(false);
  // What the server says of itself is not for people.
  expect(loadProblem({ code: "internal_error", message: "D1_ERROR" }, "the pools").text).not.toMatch(/D1/);
  expect(["owner", "admin", undefined, "viewer", "builder", "billing_admin"].map(canManage)).toEqual([true, true, true, false, false, false]);
});

it("says the largest file a service takes only where the server gives one", () => {
  const webdav = { presets: [{ id: "nextcloud" }, { id: "synology", maxFileBytes: 2 * 1024 ** 3 }] };
  const limit = (provider: object, preset: string | null) => fileLimit({ provider: provider as StorageProviderManifest, preset });
  expect(limit(webdav, "synology")).toBe("Takes files of up to 2 GB.");
  expect(limit(webdav, "nextcloud")).toBeNull();
  expect(limit({ presets: [], maxFileBytes: 2 * 1024 ** 3 }, null)).toBe("Takes files of up to 2 GB.");
  expect(limit({ presets: [] }, null)).toBeNull();
});

describe("the line about storage in the menu", () => {
  const con = (over: object = {}) => ({ id: "c", role: "primary", state: "active", breaker: "closed", breakerReason: null, nearlyFull: false, ...over }) as unknown as StorageConnection;
  const two = [con(), con({ id: "d", role: "backup" })];
  const h = (replicas: object = {}, byReason: object = {}) => ({ replicas: { lost: 0, lastCopy: 0, underReplicated: 0, ...replicas }, repairs: { waiting: 0, byReason } });

  it("says that all is safe, and how many copies there are where one number holds for every photo", () => {
    expect(standOf(h(), two, [])).toEqual({ text: "All safe, 2 copies", tone: "quiet" });
    expect(standOf(h(), [...two, con({ id: "e", role: "backup" }), con({ id: "f", role: "spare" })], []).text).toBe("All safe, 3 copies");
    // A policy may want another number for some photos; and one that could not be read may too.
    expect(standOf(h(), two, [{ id: "plc" }] as never).text).toBe("All safe");
    expect(standOf(h(), two, null).text).toBe("All safe");
  });

  it("never says safe when it could not find out", () => {
    expect(standOf(null, two, []).text).toBe("Could not be checked");
    expect(standOf({ replicas: null, repairs: null }, two, []).text).toBe("Could not be checked");
    expect(standOf(h(), null, []).text).toBe("Could not be checked");
  });

  it("asks for a person only where one can do something", () => {
    expect(standOf(h({ lost: 1 }), two, [])).toEqual({ text: "Storage needs you", tone: "bad" });
    expect(standOf(h({ lastCopy: 1 }), two, []).tone).toBe("bad");
    expect(standOf(h({ underReplicated: 3 }, { connections_full: 3 }), two, []).text).toBe("Storage needs you");
    expect(standOf(h({ underReplicated: 3 }, { copy_wanted: 3 }), two, [])).toEqual({ text: "Making copies", tone: "quiet" });
    expect(standOf(h(), [con(), con({ role: "backup", breaker: "open", breakerReason: "auth" })], []).text).toBe("Storage needs you");
    expect(standOf(h(), [con(), con({ role: "backup", nearlyFull: true })], []).text).toBe("Storage needs you");
    expect(standOf(h(), [con()], []).text).toBe("One copy each");
    expect(standOf(h(), [con({ state: "removed" })], []).text).toBe("No storage yet");
  });
});
