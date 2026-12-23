import { EMPTY_AI_FORM, aiErrorMessage, aiRequest, connectionStatus, consentText, mergeText, modelName, newPlaces, progressText, visibleFields } from "@web-console-next/components/photos/ai";
import type { AiConnection, AiProviderManifest } from "@saas/contracts/photos-ai";

const field = (key: string, over = {}) => ({ key, label: key, secret: false, required: true, placeholder: "", ...over });
const M: AiProviderManifest = {
  id: "ml", displayName: "ML", kind: "self_hosted", tasks: ["ocr"], models: {}, coldStart: true, notes: "",
  fields: [
    field("url", { label: "Server address" }),
    field("auth", { options: [{ value: "bearer", label: "Key" }, { value: "none", label: "None" }] }),
    field("apiKey", { label: "API key", secret: true, when: { key: "auth", in: ["bearer"] } }),
  ],
};
const conn = (over: Partial<AiConnection> = {}): AiConnection => ({
  id: "aic_1", provider: "ml", label: "Home", sendsTo: "ml.example.com", models: {}, tasks: { ocr: { ok: true, model: "m", latencyMs: 1, error: null, at: "" } },
  state: "active", monthlyCallCap: null, callsThisMonth: 0, tripped: null, createdAt: "", ...over,
});

describe("AI page helpers", () => {
  it("shows and asks for a key only when a key protects the server", () => {
    expect(visibleFields(M, {}).map((f) => f.key)).toEqual(["url", "auth", "apiKey"]);
    expect(visibleFields(M, { auth: "none" }).map((f) => f.key)).toEqual(["url", "auth"]);
    expect(aiRequest(M, EMPTY_AI_FORM)).toEqual({ problems: ["Enter the server address.", "Enter the API key."] });
    expect(aiRequest(M, { ...EMPTY_AI_FORM, values: { url: "http://x.example.com", auth: "none" } })).toEqual({ problems: ["The address must start with https://."] });
    expect(aiRequest(M, { ...EMPTY_AI_FORM, values: { url: "https://x.example.com", auth: "none", apiKey: "left over" }, cap: "500" })).toEqual({ fields: { url: "https://x.example.com", auth: "none" }, monthlyCallCap: 500 });
  });

  it("names every new place previews would go, and no place already agreed to", () => {
    const b = conn({ id: "aic_2", label: "Cloud", sendsTo: "api.example.com" });
    expect(newPlaces({ ocr: ["aic_1", "aic_2"] }, { aic_1: { sendsTo: "", by: "", at: "" } }, [conn(), b])).toEqual([b]);
    expect(consentText([conn(), b])).toContain("Home (ml.example.com) and Cloud (api.example.com)");
  });

  it("says what state a model is in", () => {
    expect([
      connectionStatus(conn()), connectionStatus(conn({ state: "paused" })), connectionStatus(conn({ tripped: "auth" })), connectionStatus(conn({ tripped: "unavailable" })),
      connectionStatus(conn({ monthlyCallCap: 5, callsThisMonth: 5 })), connectionStatus(conn({ tasks: {} })),
    ].map((s) => s.label)).toEqual(["Working", "Paused", "Refused its key", "Not answering", "At its monthly limit", "Not ready"]);
  });

  it("reports progress and errors in plain words", () => {
    expect(modelName("openai-compatible:org/model:7b")).toBe("org/model:7b (openai-compatible)");
    expect(progressText({ queued: 1200, done: 3, failed: 0, skipped: 9 })).toBe("3 done, 1,200 waiting, 9 skipped");
    expect(aiErrorMessage({ code: "connection_check_failed", message: "x", details: { tasks: { caption: "It refused the key", ocr: "It refused the key" } } })).toBe("That model could not be used. It refused the key.");
  });

  it("says which name a merge keeps", () => {
    expect(mergeText([{ name: "" }, { name: "Ana" }])).toBe("All their photos will be together under “Ana”. This cannot be undone.");
    expect(mergeText([{ name: "Bo" }, { name: "Ana" }])).toContain("under “Bo”. The other names are dropped.");
    expect(mergeText([{ name: "" }, { name: "" }])).toBe("All their photos will be together. This cannot be undone.");
  });
});
