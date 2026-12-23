import type { HomeAgent } from "@saas/contracts/agents";
import type { StorageConnection } from "@saas/contracts/photos";
import { agentRuns, agentStatus, folderChoices, pairCommand, readFolder, revokeText, storageOn } from "@web-console-next/components/photos/agents";
import { AGENT_FIELD, aiRequest, EMPTY_AI_FORM } from "@web-console-next/components/photos/ai";
import { connectionStatus } from "@web-console-next/components/photos/photos";

const agent = (over: Partial<HomeAgent> = {}): HomeAgent => ({ id: "agt_1", name: "NAS", online: true, version: "1.0.0", system: "linux-arm64", lastSeenAt: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z", folders: [{ name: "disk", kind: "local", readOnly: false }], ml: false, transcode: false, ...over });
const con = (over: Partial<StorageConnection> = {}) => ({ id: "con_1", label: "Attic", provider: "home-agent", agentId: "agt_1", state: "active", breaker: "closed", breakerReason: null, healthScore: 1, ...over }) as StorageConnection;

describe("a computer at home", () => {
  it("is there, away, or was never started", () => {
    expect([agent(), agent({ online: false }), agent({ online: false, lastSeenAt: null })].map((a) => agentStatus(a).label)).toEqual(["Connected", "Not connected", "Not started yet"]);
  });
  it("says what it runs, and nothing where it said nothing", () => {
    expect(agentRuns(agent())).toBe("Linux (ARM), version 1.0.0");
    expect(agentRuns(agent({ system: "darwin-arm64", version: "dev" }))).toBe("macOS (ARM), version dev");
    expect(agentRuns(agent({ system: "unknown", version: "unknown" }))).toBe("");
    expect(agentRuns(agent({ system: null, version: null }))).toBe("");
  });
  it("is told where the API is", () => {
    expect(pairCommand("https://api.example.com/")).toBe("pixelroll-agent pair --server https://api.example.com");
  });
});

describe("choosing a folder", () => {
  it("offers those of computers that are there, and says why not the others", () => {
    const all = folderChoices([agent({ id: "agt_2", name: "Old PC", online: false }), agent({ folders: [{ name: "disk", kind: "local", readOnly: false }, { name: "films", kind: "smb", readOnly: true }] })]);
    expect(all.map((c) => [c.label, c.disabled])).toEqual([["disk on NAS", false], ["films on NAS", false], ["disk on Old PC", true]]);
    expect(all[1]!.help).toBe("Network share, only to read. PixelRoll stores no photos in it.");
    expect(all[2]!.help).toMatch(/^Old PC is not connected now/);
    expect(readFolder(all[0]!.value)).toEqual({ agentId: "agt_1", folder: "disk" });
    expect(readFolder("")).toBeNull();
  });
});

describe("revoking an agent", () => {
  it("says what becomes of the storage on it", () => {
    const there = storageOn("agt_1", [con(), con({ id: "con_2", agentId: "agt_2" }), con({ id: "con_3", state: "removed" }), con({ id: "con_4", agentId: undefined } as never)]);
    expect(there.map((c) => c.id)).toEqual(["con_1"]);
    expect(revokeText(agent(), there)).toMatch(/The files of “Attic” stay on the computer, but PixelRoll cannot reach that storage until you reconnect it.*cannot be opened until then/);
    expect(revokeText(agent(), [])).toMatch(/stay as they are/);
    // Not known is not none.
    expect(revokeText(agent(), null)).toMatch(/cannot reach them until/);
  });
});

it("a computer that is off is no broken storage, and a revoked one needs somebody", () => {
  expect(connectionStatus(con({ breaker: "open", breakerReason: "unavailable" }))).toEqual({ label: "Not connected", tone: "warning" });
  expect(connectionStatus(con({ breaker: "open", breakerReason: "auth" }))).toEqual({ label: "Needs reconnecting", tone: "destructive" });
  expect(connectionStatus(con())).toMatchObject({ label: "Healthy" });
});

it("a model at home needs a computer to be chosen", () => {
  const m = { id: "immich-ml-home", fields: [{ key: AGENT_FIELD, label: "Home agent", secret: false, required: true }], tasks: [], models: {} } as never;
  expect(aiRequest(m, EMPTY_AI_FORM)).toEqual({ problems: ["Choose the computer that runs the server."] });
  expect(aiRequest(m, { ...EMPTY_AI_FORM, values: { agentId: "agt_1" } })).toEqual({ fields: { agentId: "agt_1" }, monthlyCallCap: null });
});
