import type { Env } from "../env.js";
import type { FetchLike } from "./model-calls.js";

// Immich's machine-learning server on a home network, reached through the home
// agent (home-agent design §4, PXG-6). To the rest of this folder it is a model
// like any other, at an address that exists nowhere: `.invalid` is reserved, so
// if this were ever left out, the call would fail and go to nobody.

export const AT_HOME = "immich-ml-home";
export const AGENT_RE = /^agt_([0-9A-HJKMNP-TV-Z]{26})$/;
const AT_RE = /^https:\/\/agt-([0-9a-hjkmnp-tv-z]{26})\.home-agent\.invalid(?:\/|$)/;

export const homeEndpoint = (agentId: string): string => {
  const m = AGENT_RE.exec(agentId);
  return m ? `https://agt-${m[1]!.toLowerCase()}.home-agent.invalid` : "";
};

/** The agent an address stands for. */
export function agentAt(endpoint: string): string | null {
  const m = AT_RE.exec(endpoint);
  return m ? `agt_${m[1]!.toUpperCase()}` : null;
}

/** Where a connection's pictures go, in words for people. */
export const sendsTo = (c: { provider: string; endpoint: string }): string => (c.provider === AT_HOME ? "a computer at home, through its agent" : new URL(c.endpoint).host);

const hubUrl = (tenantId: string, agentId: string, rest = "") => `https://storage-hub.internal/v1/internal/tenants/${tenantId}/agents/${agentId}${rest}`;
const HEADERS = { "x-internal-actor": "photos-worker" };

/** `fetch`, with the addresses above answered by this tenant's agents. */
export function withHome(env: Env, tenantId: string, fetchFn: FetchLike = (i, init) => fetch(i, init)): FetchLike {
  return async (input, init) => {
    const agentId = agentAt(input);
    if (!agentId) return fetchFn(input, init);
    if (!env.STORAGE_HUB_WORKER) return new Response(null, { status: 503 });
    // Built once as a request, so that the form gets its boundary.
    const req = new Request("https://form.invalid/", { method: "POST", body: init!.body!, headers: init!.headers! });
    const body = await req.arrayBuffer();
    return env.STORAGE_HUB_WORKER.fetch(hubUrl(tenantId, agentId, "/predict"), { method: "POST", headers: { ...HEADERS, "content-type": req.headers.get("content-type") ?? "" }, body, ...(init?.signal ? { signal: init.signal } : {}) });
  };
}

/** Whether it is still one of this tenant's: not once it was revoked. */
export async function isAgent(env: Env, tenantId: string, agentId: string): Promise<boolean> {
  const res = await env.STORAGE_HUB_WORKER?.fetch(hubUrl(tenantId, agentId), { headers: HEADERS });
  await res?.body?.cancel();
  return res?.ok === true;
}

/** Why an agent cannot be asked, in words for the person who adds it; null when it can. */
export async function whyNot(env: Env, tenantId: string, agentId: string): Promise<string | null> {
  const res = await env.STORAGE_HUB_WORKER?.fetch(hubUrl(tenantId, agentId), { headers: HEADERS });
  if (!res?.ok) return "Not one of this workspace's home agents";
  const { data } = (await res.json()) as { data: { name: string; online: boolean; ml: boolean } };
  if (!data.online) return `${data.name} is not connected now. Start the agent there and try again`;
  return data.ml ? null : `${data.name} has no machine-learning server set. Run "pixelroll-agent ml set http://…:3003" there first`;
}
