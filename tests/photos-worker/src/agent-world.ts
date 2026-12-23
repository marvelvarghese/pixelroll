import type { AgentPaired, AgentPairing, AgentWork, HomeAgent } from "@saas/contracts/agents";
import { agentLink } from "@storage-hub-worker/agent-link";
import { route as hub } from "@storage-hub-worker/router";
import { fakeHomeAgent } from "../../storage-adapters/src/fakes/home-agent";
import { data, hubWorld, ORG } from "./hub-world";
import type { HubWorld } from "./placement-world";
import { agentEnd, type FakeSocket } from "./sockets";

// Home agents in the hub's world. The agent is the test, or, with `atHome`, a
// folder in memory that does what it is asked.

export const HELLO = { type: "hello", protocol: 1, version: "1.0.0", system: "linux-arm64", folders: [{ name: "nas", kind: "smb", readOnly: false }], ml: true, transcode: false };

/** On a world of its own, or in one that has more in it. */
export async function agentWorld<W extends Pick<HubWorld, "env" | "call" | "sessions"> = HubWorld>(base?: W) {
  const w = (base ?? (await hubWorld())) as unknown as W;
  const env = w.env as never;
  const side = (method: string, path: string, token?: string, init: RequestInit & { duplex?: "half" } = {}) =>
    hub(new Request(`https://h/v1/agents${path}`, { ...init, method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers as Record<string, string>) } }), env);
  const code = async (name = "NAS") => (await data<AgentPairing>(await w.call("/storage/agents:pair", "POST", { name }))).code;
  const redeem = (c: string) => side("POST", ":pair", undefined, { body: JSON.stringify({ code: c, version: "1.0.0", system: "linux-arm64" }) });
  const pair = async (name = "NAS") => data<AgentPaired>(await redeem(await code(name)));
  const open = async (a: AgentPaired, hello: unknown = HELLO) => {
    const res = await side("GET", "/channel", a.token, { headers: { upgrade: "websocket" } });
    if (res.status !== 101) throw new Error(`the channel answered ${res.status}`);
    const end = agentEnd((res as unknown as { webSocket: FakeSocket }).webSocket, () => w.sessions.all.get(a.agentId)!.object as never);
    if (hello) await end.says(hello);
    return end;
  };
  const list = async (org = ORG) => data<HomeAgent[]>(await w.call("/storage/agents", "GET", undefined, "usr_owner", org));
  const link = (a: AgentPaired) => agentLink(w.env.AGENT_SESSION as DurableObjectNamespace, a.agentId);

  /** A paired machine that is there and works. */
  const atHome = async (name = "NAS", hello: Partial<typeof HELLO> = {}, files?: ReturnType<typeof fakeHomeAgent>["files"]) => {
    const a = await pair(name);
    const home = fakeHomeAgent("nas", files);
    const comes = async () => {
      const end = await open(a, null);
      end.socket.onsent = (text) => {
        const m = JSON.parse(text) as AgentWork;
        if (m.type !== "work") return;
        void (async () => {
          const body = /^(file\.put|part\.write)$/.test(m.op) ? new Uint8Array(await (await side("GET", `/streams/${m.id}`, a.token)).arrayBuffer()) : undefined;
          const r = await home.link.work(m.op, m.args, body ? { body: { stream: body, bytes: body.byteLength } } : {});
          if (r.ok && "bytes" in r) await side("PUT", `/streams/${m.id}`, a.token, { body: await new Response(r.bytes).arrayBuffer(), headers: { "x-agent-sha256": r.sha256!, "x-agent-value": encodeURIComponent(JSON.stringify(r.value)) } });
          else await end.says({ type: "result", id: m.id, ...r });
        })();
      };
      await end.says({ ...HELLO, ...hello });
      return end;
    };
    return { ...a, home, comes, end: await comes() };
  };
  return { ...w, side, code, redeem, pair, open, list, link, atHome };
}
export type AgentWorld = Awaited<ReturnType<typeof agentWorld<HubWorld>>>;
