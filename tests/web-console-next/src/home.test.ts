import type { PublicInvitation } from "@saas/contracts/membership";
import type { StorageConnection } from "@saas/contracts/photos";
import { firstSteps, leadOf, needsOf, type HomeFacts } from "@web-console-next/components/photos/home";

const con = (over: Partial<StorageConnection> = {}) => ({ id: "a", role: "primary", state: "active", breaker: "closed", breakerReason: null, nearlyFull: false, ...over }) as StorageConnection;
const counts = (lost = 0, lastCopy = 0, underReplicated = 0): HomeFacts["health"] => ({ replicas: { lost, lastCopy, underReplicated }, lastScrub: null });
const two = [con(), con({ id: "b", role: "backup" })];
const lead = (over: Partial<HomeFacts>) => leadOf({ health: counts(), connections: two, photos: 9, ...over });

describe("what home says first", () => {
  it("says that it does not know, whatever else is known", () => {
    for (const health of [null, { replicas: null, lastScrub: null }]) for (const connections of [two, [], null, undefined]) expect(lead({ health, connections })).toEqual({ kind: "unknown", count: null });
    // Nothing is owed, but where the photos are could not be read.
    expect(lead({ connections: null })).toEqual({ kind: "unknown", count: null });
  });
  it("says nothing before it was read", () => {
    expect(lead({ health: undefined })).toBeNull();
    expect(lead({ connections: undefined })).toBeNull();
    expect(lead({ photos: undefined })).toBeNull();
  });
  it("puts the worst first, with the API's number, without waiting for the rest", () => {
    const rest = { connections: undefined, photos: undefined };
    expect(lead({ health: counts(1, 3, 5), ...rest })).toEqual({ kind: "lost", count: 1 });
    expect(lead({ health: counts(0, 3, 5), ...rest })).toEqual({ kind: "last_copy", count: 3 });
    expect(lead({ health: counts(0, 0, 5), ...rest })).toEqual({ kind: "missing", count: 5 });
  });
  it("leads somebody new to storage, then to photos", () => {
    expect(lead({ connections: [], photos: 0 })?.kind).toBe("no_storage");
    expect(lead({ connections: [con({ state: "removed" })], photos: 0 })?.kind).toBe("no_storage");
    expect(lead({ photos: 0 })?.kind).toBe("no_photos");
  });
  it("does not call one copy safe", () => {
    expect(lead({ connections: [con()] })?.kind).toBe("one_copy");
    expect(lead({ connections: [con(), con({ id: "s", role: "spare" })] })?.kind).toBe("one_copy");
  });
  it("says all is well only when everything was read, and all is", () => {
    expect(lead({})).toEqual({ kind: "ok", count: 0 });
    // How many photos there are is not what safety rests on.
    expect(lead({ photos: null })?.kind).toBe("ok");
  });
});

describe("what waits for a person", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const inv = (hours: number, status = "pending") => ({ id: `inv_${hours}`, status, expiresAt: new Date(now + hours * 3_600_000).toISOString() }) as PublicInvitation;
  const kinds = (c: StorageConnection[] | null, i: PublicInvitation[] | null = []) => needsOf(c, i, now).map((n) => n.kind);
  it("asks to reconnect only where that helps", () => {
    expect(kinds([con({ breaker: "open", breakerReason: "auth" })])).toEqual(["reconnect"]);
    expect(kinds([con({ breaker: "open", breakerReason: "unavailable" })])).toEqual([]);
  });
  it("names a connection once, the most pressing thing about it", () => {
    expect(kinds([con({ nearlyFull: true }), con({ id: "b", nearlyFull: true, breaker: "open", breakerReason: "auth" })])).toEqual(["reconnect", "nearly_full"]);
    expect(kinds([con({ nearlyFull: true, state: "removed" })])).toEqual([]);
  });
  it("tells of an invitation in its last two days", () => {
    expect(needsOf([], [inv(24), inv(72), inv(-1), inv(5, "accepted")], now)).toEqual([{ kind: "invitation", invitation: inv(24) }]);
  });
  it("lists what is known when some could not be read", () => {
    expect(kinds(null, [inv(1)])).toEqual(["invitation"]);
    expect(kinds([con({ nearlyFull: true })], null)).toEqual(["nearly_full"]);
  });
});

describe("the first steps", () => {
  const done = (connections: StorageConnection[] | null, photos: number | null, servers: number | null) => firstSteps({ connections, photos, servers }).map((s) => [s.done, s.waits]);
  it("knows what was done, and that storage comes first", () => {
    expect(done([], 0, 0)).toEqual([[false, false], [false, true], [false, true]]);
    expect(done([con()], 0, 1)).toEqual([[true, false], [false, false], [true, false]]);
  });
  it("does not take what it could not read for undone", () => {
    expect(done(null, null, null)).toEqual([[null, false], [null, false], [null, false]]);
  });
});
