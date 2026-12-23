import type { PhotoImport } from "@saas/contracts/photos-imports";
import { importable, importChoices, IMPORT_KINDS, libraryFor, IMPORT_PROBLEM, IMPORT_REASON, importActs, importCounts, importName, importShare, importStatus, itemFilters, readGoogleReturn, undoText } from "@web-console-next/components/photos/imports";

const counts = { found: 0, waiting: 0, added: 0, duplicate: 0, skipped: 0, failed: 0, undone: 0, otherFiles: 0 };
const one = (over: Partial<PhotoImport> = {}): PhotoImport => ({ id: "imp_1", libraryId: "lib_1", kind: "folder", source: {}, state: "running", phase: "find", counts, problem: null, createdAt: "", updatedAt: "", finishedAt: null, ...over });
const label = () => "Family R2";

describe("an import in words", () => {
  it("is named by where the photos were", () => {
    expect(importName(one({ source: { connectionId: "c", folder: "Pictures/2019" } }), label)).toBe("Pictures/2019 on Family R2");
    expect(importName(one({ source: { connectionId: "c", folder: "" } }), label)).toBe("Everything on Family R2");
    expect(importName(one({ kind: "takeout", source: { connectionId: "c", folder: "Takeout" } }), label)).toBe("Google Takeout in Takeout on Family R2");
    expect(importName(one({ kind: "immich", source: { url: "https://photos.example.com" } }), label)).toBe("Immich at photos.example.com");
    expect(importName(one({ kind: "picker", source: { account: "ann@example.com" } }), label)).toBe("Google Photos of ann@example.com");
  });

  it("says how it stands, and only the numbers there are", () => {
    expect(importStatus(one())).toEqual({ label: "Looking", tone: "secondary" });
    expect(importStatus(one({ problem: "storage_full" })).label).toBe("Waiting");
    expect(importStatus(one({ kind: "picker", source: { pickerUrl: "https://photos.google.com/x" } })).label).toBe("Waiting for you to choose");
    expect(importCounts(one())).toBe("0 added");
    expect(importCounts(one({ counts: { ...counts, found: 1501, added: 1200, waiting: 300, skipped: 1 } }))).toBe("1,200 added, 300 to go, 1 left out");
    expect(importCounts(one({ state: "done", counts: { ...counts, found: 3, duplicate: 3 } }))).toBe("3 here already");
  });

  it("shows how far it is only once it knows how much there is", () => {
    const c = { ...counts, found: 10, waiting: 4 };
    expect(importShare(one({ counts: c }))).toBeNull();
    expect(importShare(one({ counts: c, phase: "take" }))).toBeCloseTo(0.6);
    expect(importShare(one({ counts: c, phase: "take", state: "failed" }))).toBeNull();
  });

  it("offers what can be done, and nothing that cannot", () => {
    expect(importActs(one())).toEqual({ stop: true, resume: false, undo: false });
    expect(importActs(one({ state: "done", counts: { ...counts, added: 2 } }))).toEqual({ stop: false, resume: false, undo: true });
    expect(importActs(one({ state: "done", counts: { ...counts, failed: 1 } })).resume).toBe(true);
    expect(importActs(one({ state: "cancelled" })).resume).toBe(true);
    expect(importActs(one({ kind: "picker", state: "failed", problem: "selection_expired" })).resume).toBe(false);
    expect(importActs(one({ kind: "picker", state: "failed", problem: "storage_full" })).resume).toBe(true);
    for (const state of ["undoing", "undone"] as const) expect(importActs(one({ state, counts: { ...counts, added: 1 } }))).toEqual({ stop: false, resume: false, undo: false });
  });

  it("promises before undoing that a folder's files stay", () => {
    expect(undoText(one({ counts: { ...counts, added: 1 } }))).toMatch(/^1 photo goes to the trash.*files stay in their folder/);
    expect(undoText(one({ kind: "immich", counts: { ...counts, added: 2 } }))).toMatch(/^2 photos go.*Nothing changes where they came from.*Albums and tags it made stay, without these photos/);
  });

  it("lists what went wrong first, and leaves out empty lists", () => {
    expect(itemFilters({ ...counts, added: 5, skipped: 2, failed: 1 }).map((f) => [f.state, f.n])).toEqual([["failed", 1], ["skipped", 2], ["added", 5]]);
  });

  it("has a plain sentence for everything that can go wrong", () => {
    for (const t of [...Object.values(IMPORT_PROBLEM), ...Object.values(IMPORT_REASON)]) expect(t).toMatch(/^[A-Z][^_]+$/);
  });

  it("reads what Google sent the browser back with", () => {
    const ref = `isc_${"a".repeat(32)}`;
    expect(readGoogleReturn(`?library=lib_1&storageCredential=${ref}&provider=google-photos`)).toEqual({ credential: ref, library: "lib_1" });
    expect(readGoogleReturn("?connectError=denied&provider=google-photos")).toEqual({ error: expect.stringMatching(/Nothing was imported/) });
    expect(readGoogleReturn(`?storageCredential=${ref}&provider=google-drive`)).toBeNull();
    expect(readGoogleReturn("?provider=google-photos&storageCredential=<x>")).toEqual({ error: expect.any(String) });
    expect(readGoogleReturn("")).toBeNull();
  });

  it("goes only into a library that the person may add to and that is not encrypted, and never into another than they said", () => {
    const key = { keyId: "0123456789abcdef" };
    const all = [{ id: "a", role: "viewer", encryption: null }, { id: "b", role: "owner", encryption: key }, { id: "c", role: "editor", encryption: null }, { id: "d", role: "owner", encryption: null }] as const;
    const may = importable([...all]);
    expect(may.map((l) => l.id)).toEqual(["c", "d"]);
    expect([libraryFor(may, "d"), libraryFor(may, "b"), libraryFor(may, "gone"), libraryFor(may, null), libraryFor([], null)]).toEqual(["d", null, null, "c", null]);
  });
});

it("puts a source that cannot be used here yet below the rest, and hides nothing when it does not know", () => {
  expect(importChoices(null)).toEqual(IMPORT_KINDS);
  expect(importChoices([{ kind: "picker", available: true }, { kind: "takeout" }])).toEqual(IMPORT_KINDS);
  const off = importChoices([{ kind: "picker", available: false }]);
  expect(off.map((k) => k.value)).toEqual(["takeout", "immich", "folder", "picker"]);
  expect(off[3]).toMatchObject({ disabled: true, help: "Not available yet" });
});
