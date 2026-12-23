import { route as hub } from "@storage-hub-worker/router";
import { agentAt, homeEndpoint, withHome, whyNot } from "@photos-worker/ai/at-home";
import { askModel, ModelError } from "@photos-worker/ai/model-calls";
import { aiProvider, modelId, readFields, targetOf } from "@photos-worker/ai/providers";
import { safeEndpoint } from "@photos-worker/ai/safe-endpoint";
import type { AgentWork } from "@saas/contracts/agents";
import { agentWorld, HELLO, type AgentWorld } from "./agent-world";
import { OTHER_ORG, restoreGlobals } from "./hub-world";
import mlFaces from "./fixtures/immich-ml-faces.json";

// Immich's machine learning at home (PXG-6): from the model call in
// photos-worker, through storage-hub-worker and the agent's channel, to a
// server that is a stand-in here. The real agent and a real server are in
// e2e/agent.mjs.

afterEach(() => restoreGlobals());

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const ML = aiProvider("immich-ml-home")!;

/** An agent whose machine-learning server answers with this. */
async function mlWorld(answer: () => { status: number; body?: string } | { code: string }) {
  const w = await agentWorld();
  const a = await w.pair("GPU");
  const asked: { type: string; body: string }[] = [];
  const comes = async (hello = HELLO) => {
    const end = await w.open(a, hello);
    end.socket.onsent = (text) => {
      const m = JSON.parse(text) as AgentWork;
      if (m.type !== "work") return;
      void (async () => {
        expect(m.op).toBe("ml.predict");
        expect(m.args).toEqual({});
        const got = await w.side("GET", `/streams/${m.id}`, a.token);
        asked.push({ type: got.headers.get("content-type")!, body: Buffer.from(await got.arrayBuffer()).toString("latin1") });
        const r = answer();
        if ("code" in r) return end.says({ type: "result", id: m.id, ok: false, code: r.code, message: "x" });
        await w.side("PUT", `/streams/${m.id}`, a.token, { body: r.body ?? new Uint8Array(), headers: { "x-agent-sha256": "", "x-agent-value": encodeURIComponent(JSON.stringify({ status: r.status })) } });
      })();
    };
    return end;
  };
  const env = { STORAGE_HUB_WORKER: { fetch: (u: string, i?: RequestInit) => hub(new Request(u, i), w.env as never) } } as never;
  const ask = (tenant = w.tenantId) => askModel(targetOf(ML, homeEndpoint(a.agentId), {}, "buffalo_l", 0), "faces", JPEG, withHome(env, tenant, () => Promise.reject(new Error("went out to the internet"))));
  return { ...w, a, asked, comes, ask, env, why: (tenant: string) => whyNot(env, tenant, a.agentId) };
}
const failure = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e);
  if (!(err instanceof ModelError)) throw new Error(`expected a ModelError, got ${String(err)}`);
  return err.code;
};

describe("a machine-learning server at home", () => {
  it("is asked through the agent, in Immich's own form", async () => {
    const w = await mlWorld(() => ({ status: 200, body: JSON.stringify(mlFaces) }));
    await w.comes();
    const answer = await w.ask();
    if (answer.task !== "faces") throw new Error("not faces");
    expect(answer.faces.length).toBeGreaterThan(0);
    expect(w.asked[0]!.type).toMatch(/^multipart\/form-data; boundary=/);
    expect(w.asked[0]!.body).toContain('"facial-recognition"');
    expect(w.asked[0]!.body).toContain(Buffer.from(JPEG).toString("latin1"));
  });

  it.each([
    [{ status: 500, body: "x" }, "unavailable"],
    [{ status: 307 }, "unavailable"],
    [{ status: 422 }, "bad_request"],
    [{ status: 200, body: "<html>" }, "bad_answer"],
    [{ status: Number.NaN }, "unavailable"],
    [{ code: "unavailable" }, "unavailable"],
    [{ code: "busy" }, "throttled"],
    [{ code: "refused" }, "unavailable"],
  ])("answers %j as %s", async (answer, code) => {
    const w = await mlWorld(() => answer);
    await w.comes();
    expect(await failure(w.ask())).toBe(code);
  });

  it("waits while the machine is away, and is over when the agent is revoked", async () => {
    const w = await mlWorld(() => ({ status: 200, body: "{}" }));
    expect(await failure(w.ask())).toBe("unavailable");
    await w.comes();
    await w.call(`/storage/agents/${w.a.agentId}`, "DELETE");
    expect(await failure(w.ask())).toBe("auth");
    expect(w.asked).toEqual([]);
  });

  it("is its own workspace's only", async () => {
    const w = await mlWorld(() => ({ status: 200, body: JSON.stringify(mlFaces) }));
    await w.comes();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    const other = (await w.control.prepare("SELECT id FROM photos_tenant WHERE id <> ?").bind(w.tenantId).first<{ id: string }>())!.id;
    expect(await failure(w.ask(other))).toBe("auth");
    expect(await w.why(other)).toMatch(/Not one of this workspace/);
    expect(w.asked).toEqual([]);
    // Nobody outside asks for this: the edge lets no such path through, and a person is no Worker.
    const res = await hub(new Request(`https://h/v1/internal/tenants/${w.tenantId}/agents/${w.a.agentId}/predict`, { method: "POST", headers: { "x-actor-subject-id": "usr_owner" }, body: "x" }), w.env as never);
    expect(res.status).toBe(404);
  });

  it("says what is missing before it is added", async () => {
    const w: AgentWorld & { comes(h?: typeof HELLO): Promise<unknown>; why(t: string): Promise<string | null> } = await mlWorld(() => ({ status: 200 }));
    expect(await w.why(w.tenantId)).toMatch(/GPU is not connected/);
    await w.comes({ ...HELLO, ml: false });
    expect(await w.why(w.tenantId)).toMatch(/pixelroll-agent ml set/);
    await w.comes();
    expect(await w.why(w.tenantId)).toBeNull();
  });
});

describe("its address", () => {
  it("stands for an agent, and leads nowhere on the internet", () => {
    const id = "agt_01MAH3SAW6Z74ZWEKHYE5K67WM";
    const at = homeEndpoint(id);
    expect([agentAt(at), agentAt(`${at}/predict`)]).toEqual([id, id]);
    expect(safeEndpoint(at)).toMatchObject({ ok: true });
    expect(new URL(at).hostname.endsWith(".invalid")).toBe(true);
    for (const no of ["https://ml.example.com", "https://agt-x.home-agent.invalid", `${at}.evil.test`, "not a url"]) expect(agentAt(no)).toBeNull();
    expect(readFields(ML, { agentId: id })).toMatchObject({ endpoint: at, secrets: {} });
    for (const agentId of ["", "agt_x", "https://evil.test", `${id}/..`]) expect(readFields(ML, { agentId })).toHaveProperty("problems.agentId");
  });

  it("files what it finds with what the same model found another way", () => {
    expect(modelId("immich-ml-home", "buffalo_l")).toBe(modelId("immich-ml", "buffalo_l"));
  });
});
