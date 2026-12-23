import type { AgentPaired, AgentPairing, AgentWork, HomeAgent } from "@saas/contracts/agents";
import { agentLink } from "@storage-hub-worker/agent-link";
import { plainCode } from "@storage-hub-worker/agents";
import { readHello } from "@storage-hub-worker/agent-session";
import { route as hub } from "@storage-hub-worker/router";
import { data, errorCode, hubWorld, ORG, OTHER_ORG, pass, restoreGlobals } from "./hub-world";
import { agentEnd, type FakeSocket } from "./sockets";

// Home agents (PXG-2): pairing, the channel, work over it, and revoking. The
// agent here is the test; the real one is in e2e/agent.mjs.

const HELLO = { type: "hello", protocol: 1, version: "1.0.0", system: "linux-arm64", folders: [{ name: "nas", kind: "smb", readOnly: false }], ml: true, transcode: false };

async function agentWorld() {
  const w = await hubWorld();
  const env = w.env as never;
  const side = (method: string, path: string, token?: string, init: RequestInit & { duplex?: "half" } = {}) =>
    hub(new Request(`https://h/v1/agents${path}`, { ...init, method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers as Record<string, string>) } }), env);
  const code = async (name = "NAS") => (await data<AgentPairing>(await w.call("/storage/agents:pair", "POST", { name }))).code;
  const redeem = (c: string) => side("POST", ":pair", undefined, { body: JSON.stringify({ code: c, version: "1.0.0", system: "linux-arm64" }) });
  const pair = async (name = "NAS") => data<AgentPaired>(await redeem(await code(name)));
  const open = async (a: AgentPaired, hello: unknown = HELLO) => {
    const res = await side("GET", "/channel", a.token, { headers: { upgrade: "websocket" } });
    expect(res.status).toBe(101);
    const end = agentEnd((res as unknown as { webSocket: FakeSocket }).webSocket, () => w.sessions.all.get(a.agentId)!.object as never);
    if (hello) await end.says(hello);
    return end;
  };
  const list = async (org = ORG) => data<HomeAgent[]>(await w.call("/storage/agents", "GET", undefined, "usr_owner", org));
  const link = (a: AgentPaired) => agentLink(w.env.AGENT_SESSION as DurableObjectNamespace, a.agentId);
  return { ...w, side, code, redeem, pair, open, list, link };
}
type World = Awaited<ReturnType<typeof agentWorld>>;
/** The work an agent was sent, once there is some. */
const workOf = async (s: FakeSocket): Promise<AgentWork> => {
  for (;;) {
    const m = s.got.map((x) => JSON.parse(x) as AgentWork).filter((x) => x.type === "work").at(-1);
    if (m) return m;
    await new Promise((r) => setTimeout(r, 1));
  }
};

afterEach(() => restoreGlobals());

describe("pairing", () => {
  let w: World;
  beforeEach(async () => void (w = await agentWorld()));

  it("trades a code for a token once, however it is typed", async () => {
    const c = await w.code();
    const res = await w.redeem(` ${c.toLowerCase().replace("-", "")} `);
    expect([res.status, res.headers.get("cache-control")]).toEqual([201, "no-store"]);
    const a = await data<AgentPaired>(res);
    expect(a.token).toMatch(new RegExp(`^pra_${a.agentId.slice(4)}_[\\w-]{43}$`));
    expect(await errorCode(await w.redeem(c))).toEqual([400, "pairing_code_invalid"]);
    expect((await w.list()).map((x) => [x.name, x.online, x.version])).toEqual([["NAS", false, "1.0.0"]]);
    expect((await w.events()).map((e) => e.type)).toEqual(["storage.agent.paired"]);
  });

  it("gives a code to one of two who ask at once", async () => {
    const c = await w.code();
    const all = await Promise.all([1, 2, 3].map(() => w.redeem(c)));
    expect(all.map((r) => r.status).sort()).toEqual([201, 400, 400]);
  });

  it("refuses an old code, a wrong one and none", async () => {
    const c = await w.code();
    pass(10 * 60_000 + 1);
    for (const x of [c, "AAAAA-AAAAA", "", "x".repeat(5000)]) expect(await errorCode(await w.redeem(x))).toEqual([400, "pairing_code_invalid"]);
    expect(plainCode("oOiIlL-0011z")).toBe("0011110011Z");
  });

  it("keeps hashes only", async () => {
    const c = await w.code();
    const a = await w.pair("B");
    const rows = JSON.stringify([(await w.control.prepare("SELECT * FROM home_agent").all()).results, (await w.control.prepare("SELECT * FROM home_agent_code").all()).results]);
    for (const secret of [c, plainCode(c), a.token, a.token.slice(-43)]) expect(rows).not.toContain(secret);
  });

  it("is for owners and admins, with a few codes at a time", async () => {
    expect(await errorCode(await w.call("/storage/agents:pair", "POST", { name: "x" }, "usr_viewer"))).toEqual([403, "forbidden"]);
    expect(await errorCode(await w.call("/storage/agents:pair", "POST", { name: " \u0000 " }))).toEqual([400, "validation_failed"]);
    for (let i = 0; i < 5; i++) await w.code();
    expect(await errorCode(await w.call("/storage/agents:pair", "POST", { name: "x" }))).toEqual([429, "rate_limited"]);
    pass(10 * 60_000 + 1);
    await w.code();
  });

  it("stops at twenty agents", async () => {
    for (let i = 0; i < 19; i++) await w.pair(`a${i}`);
    const [one, two] = [await w.code(), await w.code()];
    expect((await w.redeem(one)).status).toBe(201);
    expect(await errorCode(await w.redeem(two))).toEqual([409, "agent_limit_reached"]);
    expect(await errorCode(await w.call("/storage/agents:pair", "POST", { name: "x" }))).toEqual([409, "agent_limit_reached"]);
  });
});

describe("the channel", () => {
  let w: World;
  let a: AgentPaired;
  beforeEach(async () => {
    w = await agentWorld();
    a = await w.pair();
  });

  it("opens for the token alone", async () => {
    const other = await w.pair("B");
    const up = { headers: { upgrade: "websocket" } };
    const mixed = `pra_${a.agentId.slice(4)}_${other.token.slice(-43)}`;
    for (const t of [undefined, "usr_owner", mixed, `pra_${"0".repeat(26)}_${"a".repeat(43)}`, a.token.slice(0, -1), `${a.token}A`]) expect((await w.side("GET", "/channel", t, up)).status).toBe(401);
    // A made-up id leaves nothing in storage.
    expect([...(w.sessions.all.get(`agt_${"0".repeat(26)}`)!.storage.data.keys())]).toEqual([]);
    expect((await w.side("GET", "/channel", a.token)).status).toBe(426);
  });

  it("shows what the agent says, and that it is there", async () => {
    const s = await w.open(a, null);
    expect((await w.list())[0]!.online).toBe(false);
    await s.says(HELLO);
    expect((await w.list())[0]).toMatchObject({ online: true, version: "1.0.0", system: "linux-arm64", folders: [{ name: "nas", kind: "smb", readOnly: false }], ml: true, transcode: false });
    pass(70_000);
    s.pings();
    pass(70_000);
    expect((await w.list())[0]!.online).toBe(true);
    pass(10_000);
    const gone = (await w.list())[0]!;
    // What it could do is still known.
    expect([gone.online, gone.ml, gone.folders.length]).toEqual([false, true, 1]);
  });

  it("goes on after the object was put to sleep", async () => {
    const s = await w.open(a);
    w.sessions.restart();
    expect((await w.list())[0]!.online).toBe(true);
    const asked = w.link(a).work("x", {});
    await s.says({ type: "result", id: (await workOf(s.socket)).id, ok: true, value: 7 });
    expect(await asked).toEqual({ ok: true, value: 7 });
  });

  it("keeps one channel, the newest", async () => {
    const s = await w.open(a);
    await w.open(a);
    expect(s.socket.closed).toBe(4001);
  });

  it("notices a machine that went without a word", async () => {
    const s = await w.open(a);
    pass(5 * 60_000 + 1);
    await w.sessions.ring();
    expect(s.socket.closed).toBe(1001);
    expect(await w.sessions.ring()).toBe(0);
  });

  it("does not take what it cannot read for a hello", async () => {
    for (const bad of ["{", "null", { type: "result" }, { ...HELLO, protocol: 2 }]) {
      const s = await w.open(a, bad);
      expect(s.socket.closed).toBe(4002);
    }
    const said = readHello(JSON.stringify({ ...HELLO, version: "<script>", system: 5, folders: [{ name: "../etc" }, { name: "ok", kind: "what" }, { name: "ok" }, null, ...Array.from({ length: 99 }, (_, i) => ({ name: `f${i}` }))], ml: "yes" }));
    expect(said).toMatchObject({ version: "unknown", system: "unknown", ml: false });
    expect(said!.folders.length).toBeLessThanOrEqual(50);
    expect(said!.folders[0]).toEqual({ name: "ok", kind: "local", readOnly: false });
  });
});

describe("work", () => {
  let w: World;
  let a: AgentPaired;
  let s: Awaited<ReturnType<World["open"]>>;
  beforeEach(async () => {
    w = await agentWorld();
    a = await w.pair();
    s = await w.open(a);
  });

  it("joins the agent's requests to the one that waits", async () => {
    const asked = w.link(a).work("write", { key: "é/ü.jpg" }, { body: { stream: new TextEncoder().encode("hello"), bytes: 5, type: "image/jpeg" } });
    const m = await workOf(s.socket);
    expect([m.op, m.args]).toEqual(["write", { key: "é/ü.jpg" }]);
    const got = await w.side("GET", `/streams/${m.id}`, a.token);
    expect([await got.text(), got.headers.get("x-agent-body-bytes"), got.headers.get("content-type")]).toEqual(["hello", "5", "image/jpeg"]);
    // Once.
    expect((await w.side("GET", `/streams/${m.id}`, a.token)).status).toBe(404);
    const put = w.side("PUT", `/streams/${m.id}`, a.token, { body: "answer", headers: { "x-agent-sha256": "ab", "x-agent-value": encodeURIComponent('{"é":1}') } });
    const r = await asked;
    if (!r.ok || !("bytes" in r)) throw new Error("no bytes");
    expect([await new Response(r.bytes).text(), r.sha256, r.value]).toEqual(["answer", "ab", { é: 1 }]);
    expect((await put).status).toBe(204);
    expect((await w.side("PUT", `/streams/${m.id}`, a.token, { body: "more" })).status).toBe(404);
  });

  it("is one agent's own", async () => {
    const other = await w.pair("B");
    const t = await w.open(other);
    const asked = w.link(a).work("x", {});
    const m = await workOf(s.socket);
    expect((await w.side("PUT", `/streams/${m.id}`, other.token, { body: "forged" })).status).toBe(404);
    await t.says({ type: "result", id: m.id, ok: true, value: "forged" });
    await s.says({ type: "result", id: m.id, ok: true, value: "true" });
    expect(await asked).toEqual({ ok: true, value: "true" });
  });

  it("passes on a failure in words of ours", async () => {
    const asked = w.link(a).work("x", {});
    await s.says({ type: "result", id: (await workOf(s.socket)).id, ok: false, code: "whatever", message: `line\n${"x".repeat(999)}` });
    const r = await asked;
    expect(r).toMatchObject({ ok: false, code: "unavailable" });
    if (!r.ok) expect([r.message.length, r.message.includes("\n")]).toEqual([200, false]);
  });

  it("fails at once when the agent is away, leaves, or has enough to do", async () => {
    const asked = w.link(a).work("x", {}, { body: { stream: new Uint8Array(3), bytes: 3 } });
    await workOf(s.socket);
    await s.leaves();
    expect(await asked).toMatchObject({ ok: false, code: "unavailable" });
    expect(await w.link(a).work("x", {})).toMatchObject({ ok: false, code: "unavailable" });
    const back = await w.open(a);
    const many = Array.from({ length: 9 }, () => w.link(a).work("x", {}));
    expect(await Promise.race(many)).toMatchObject({ ok: false, code: "busy" });
    await back.leaves();
    expect((await Promise.all(many)).filter((r) => !r.ok && r.code === "unavailable")).toHaveLength(8);
  });

  it("gives up after its time, and says so to the agent", async () => {
    expect(await w.link(a).work("x", {}, { timeoutMs: 20 })).toMatchObject({ ok: false, code: "unavailable" });
    const { id } = await workOf(s.socket);
    expect(s.socket.got.map((x) => JSON.parse(x) as { type: string; id?: string }).at(-1)).toEqual({ type: "cancel", id });
    expect((await w.side("PUT", `/streams/${id}`, a.token, { body: "late" })).status).toBe(404);
  });
});

describe("an answer in bytes", () => {
  let w: World;
  let a: AgentPaired;
  let s: Awaited<ReturnType<World["open"]>>;
  /** The agent has begun to send, and sends more when it is told to. */
  const begun = async (opts: Parameters<ReturnType<World["link"]>["work"]>[2] = {}) => {
    const asked = w.link(a).work("read", {}, opts);
    const { id } = await workOf(s.socket);
    let more!: (n: number) => void;
    const body = new ReadableStream<Uint8Array>({ start: (ctl) => void (more = (n) => ctl.enqueue(new Uint8Array(n))) });
    const put = w.side("PUT", `/streams/${id}`, a.token, { body, duplex: "half" });
    more(3);
    const r = await asked;
    if (!r.ok || !("bytes" in r)) throw new Error("no bytes");
    const from = r.bytes.getReader();
    expect((await from.read()).value).toHaveLength(3);
    return { put, more, from };
  };
  beforeEach(async () => {
    w = await agentWorld();
    a = await w.pair();
    s = await w.open(a);
  });

  it("is cut when the agent is revoked", async () => {
    const { put, from } = await begun();
    const next = from.read();
    await Promise.all([expect(next).rejects.toBeDefined(), w.call(`/storage/agents/${a.agentId}`, "DELETE")]);
    expect((await put).status).toBe(409);
  });

  it("is cut when the agent stops in the middle, and counts as work until then", async () => {
    const { put, from } = await begun({ timeoutMs: 50 });
    await expect(from.read()).rejects.toBeDefined();
    expect((await put).status).toBe(409);
    s = await w.open(a);
    await begun();
    const many = Array.from({ length: 8 }, () => w.link(a).work("x", {}));
    expect(await Promise.race(many)).toMatchObject({ ok: false, code: "busy" });
    await s.leaves();
    await Promise.all(many);
  });

  it("is no longer than was asked for", async () => {
    const { put, more, from } = await begun({ maxBytes: 5 });
    more(3);
    await expect(from.read()).rejects.toBeDefined();
    expect((await put).status).toBe(409);
  });

  it("ends what the agent is fetching, too", async () => {
    const asked = w.link(a).work("write", {}, { body: { stream: new ReadableStream({ start: (ctl) => ctl.enqueue(new Uint8Array(3)) }), bytes: 9 } });
    const got = (await w.side("GET", `/streams/${(await workOf(s.socket)).id}`, a.token)).body!.getReader();
    expect((await got.read()).value).toHaveLength(3);
    const next = got.read();
    await Promise.all([expect(next).rejects.toBeDefined(), w.call(`/storage/agents/${a.agentId}`, "DELETE")]);
    expect(await asked).toMatchObject({ ok: false, code: "revoked" });
  });
});

describe("revoking", () => {
  it("ends the channel, the work and the token, and stays so", async () => {
    const w = await agentWorld();
    const a = await w.pair();
    const s = await w.open(a);
    const asked = w.link(a).work("x", {});
    const { id } = await workOf(s.socket);
    expect(await errorCode(await w.call(`/storage/agents/${a.agentId}`, "DELETE", undefined, "usr_viewer"))).toEqual([403, "forbidden"]);
    expect((await w.call(`/storage/agents/${a.agentId}`, "DELETE")).status).toBe(200);
    expect(s.socket.closed).toBe(4003);
    expect(await asked).toMatchObject({ ok: false, code: "revoked" });
    w.sessions.restart();
    expect((await w.side("PUT", `/streams/${id}`, a.token, { body: "late" })).status).toBe(401);
    expect((await w.side("GET", "/channel", a.token, { headers: { upgrade: "websocket" } })).status).toBe(401);
    expect(await w.link(a).work("x", {})).toMatchObject({ ok: false, code: "revoked" });
    expect(await w.list()).toEqual([]);
    expect(await errorCode(await w.call(`/storage/agents/${a.agentId}`, "DELETE"))).toEqual([404, "not_found"]);
    expect((await w.events()).map((e) => e.type)).toEqual(["storage.agent.paired", "storage.agent.revoked"]);
  });

  it("holds for an agent that never connected", async () => {
    const w = await agentWorld();
    const a = await w.pair();
    await w.call(`/storage/agents/${a.agentId}`, "DELETE");
    expect((await w.side("GET", "/channel", a.token, { headers: { upgrade: "websocket" } })).status).toBe(401);
  });

  it("can be the agent's own wish", async () => {
    const w = await agentWorld();
    const a = await w.pair();
    expect((await w.side("DELETE", "/self", "nobody")).status).toBe(401);
    expect((await w.side("DELETE", "/self", a.token)).status).toBe(200);
    expect(await w.list()).toEqual([]);
    expect((await w.side("DELETE", "/self", a.token)).status).toBe(401);
  });

  it("is seen and renamed by its own workspace only", async () => {
    const w = await agentWorld();
    const a = await w.pair();
    await w.call("/photos/tenants", "POST", undefined, "usr_owner", OTHER_ORG);
    expect([(await w.list()).length, await w.list(OTHER_ORG)]).toEqual([1, []]);
    for (const [method, body] of [["PATCH", { name: "Mine" }], ["DELETE", undefined]] as const) expect(await errorCode(await w.call(`/storage/agents/${a.agentId}`, method, body, "usr_owner", OTHER_ORG))).toEqual([404, "not_found"]);
    expect((await data<HomeAgent>(await w.call(`/storage/agents/${a.agentId}`, "PATCH", { name: "Cellar" }))).name).toBe("Cellar");
  });
});
