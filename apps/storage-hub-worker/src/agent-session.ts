import { DurableObject } from "cloudflare:workers";
import { AGENT_CLOSE, AGENT_GONE_MS, AGENT_PIECE_BYTES, AGENT_PROTOCOL, type AgentAbilities, type AgentErrorCode, type AgentFolder, type AgentHello, type AgentWork } from "@saas/contracts/agents";
import { contextForTenant, controlScope, homeAgentIdentity } from "@saas/photos-db";
import type { Env } from "./env.js";
import { errorResponse, requestIdOf, successResponse } from "./http.js";

// The AgentSession Durable Object (home-agent design §2, PXG-2): our end of one
// home agent's channel, addressed by the agent's id.
//
// The channel is a WebSocket the agent opened. It hibernates: an agent that is
// only there costs nothing, and its "ping" is answered without waking anything.
// Work goes down the channel as a small JSON message. Bytes never do: the agent
// fetches or sends them in an HTTPS request of its own, which is joined here to
// the request that is waiting for them, so a slow side slows the other down and
// nothing is kept.
//
// Every request of the agent carries its token and is checked here, against this
// object's own record, so a revoked agent is refused from the moment it is
// revoked. What an agent says is a stranger's word: it is cut to size here, and
// whoever asked for it looks at it again.
//
//   the agent's (agent-channel.ts):  GET /channel · GET, PUT /streams/{id} · GET /check
//   ours (agent-link.ts):            POST /work · GET /status · POST /revoke

const WHO = "who";
const REVOKED = "revoked";
/** Work at one time; more is answered `busy` and tried again by whoever asked. */
export const MAX_WORK = 8;
const CHECK_EVERY_MS = 5 * 60_000;
const SEEN_EVERY_MS = 60 * 60_000;
const MAX_FOLDERS = 50;
const FOLDER_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const STREAM_RE = /^\/streams\/([0-9a-f-]{36})$/;
const ERROR_CODES: AgentErrorCode[] = ["not_found", "invalid", "conflict", "quota", "refused", "busy", "unavailable", "changed"];

interface Who {
  agentId: string;
  tenantId: string;
  tokenHash: string;
}

/** Kept with the socket while the object sleeps. */
interface Attached {
  since: number;
  /** When it was last written to the agent's row. */
  seenAt: number;
  hello: (AgentAbilities & { version: string; system: string }) | null;
}

interface Pending {
  socket: WebSocket;
  /** Answers whoever asked, once. With bytes, the work goes on until they are all there. */
  settle(r: Response, more?: boolean): void;
  /** The end of it: nothing more goes either way. */
  end(): void;
  /** Cuts the bytes that are on their way, in both directions. */
  cut: AbortController;
  /** The most bytes that may come back. */
  most: number;
  /** Bytes for the agent to fetch, once. */
  body: ReadableStream<Uint8Array> | null;
  bodyBytes: number;
  type: string;
  /** Bytes the agent sent have begun to reach whoever asked. */
  sending: boolean;
}

export interface AgentStatus {
  online: boolean;
  /** Epoch ms; null when it never connected to this object. */
  lastSeenAt: number | null;
  hello: Attached["hello"];
}

/** What an answer in bytes may hold when whoever asked did not say. */
const MOST_BYTES = 2 * AGENT_PIECE_BYTES;

/** A pipe the runtime moves bytes through by itself, at no cost of ours; tests have only the slower kind. */
const pipe = (): { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } => (typeof IdentityTransformStream === "undefined" ? new TransformStream<Uint8Array, Uint8Array>() : new IdentityTransformStream());

/** The same, that breaks after `most` bytes. */
function pipeOf(most: number): ReturnType<typeof pipe> {
  let n = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, ctl) => {
      if ((n += chunk.byteLength) > most) throw new Error("too many bytes");
      ctl.enqueue(chunk);
    },
  });
}

const failed = (code: AgentErrorCode | "revoked", message: string) => Response.json({ ok: false, code, message });

function parsed(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** What an agent says about itself, cut to what we have asked for. Null when it is not a hello. */
export function readHello(text: string): Attached["hello"] {
  const m = parsed(text) as Partial<AgentHello> | null;
  if (m?.type !== "hello" || m.protocol !== AGENT_PROTOCOL) return null;
  const word = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : "unknown");
  const folders: AgentFolder[] = [];
  for (const f of Array.isArray(m.folders) ? m.folders.slice(0, MAX_FOLDERS) : []) {
    if (!f || typeof f.name !== "string" || !FOLDER_RE.test(f.name) || folders.some((x) => x.name === f.name)) continue;
    folders.push({ name: f.name, kind: f.kind === "smb" || f.kind === "sftp" ? f.kind : "local", readOnly: f.readOnly === true });
  }
  return { version: word(m.version, /^[\w.+-]{1,40}$/), system: word(m.system, /^[a-z0-9-]{1,40}$/), folders, ml: m.ml === true, transcode: m.transcode === true };
}

/** Equal, in a time that does not tell how much of it was right. */
function sameHash(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export class AgentSession extends DurableObject<Env> {
  /** Told when an agent has come; set by the Worker's entry module, as ConnectionGovernor's check is. */
  static arrived: (env: Env, tenantId: string, agentId: string) => Promise<void> = async () => undefined;
  private readonly pending = new Map<string, Pending>();
  private who: Who | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** The agent whose token has this hash, or null. */
  private async known(agentId: string, tokenHash: string): Promise<Who | null> {
    if (await this.ctx.storage.get(REVOKED)) return null;
    this.who ??= (await this.ctx.storage.get<Who>(WHO)) ?? null;
    if (!this.who) {
      const row = await homeAgentIdentity(this.env, agentId);
      if (!row) return null;
      const who = { agentId, tenantId: row.tenantId, tokenHash: row.tokenHash };
      // Only once the token was right: a made-up id leaves nothing behind.
      if (!sameHash(who.tokenHash, tokenHash)) return null;
      // It may have been revoked while the row was read.
      if (await this.ctx.storage.get(REVOKED)) return null;
      await this.ctx.storage.put(WHO, who);
      this.who = who;
    }
    return sameHash(this.who.tokenHash, tokenHash) ? this.who : null;
  }

  private seen(ws: WebSocket): number {
    const a = ws.deserializeAttachment() as Attached | null;
    return Math.max(this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0, a?.since ?? 0);
  }

  /** The agent's socket, if it is there and has said who it is. */
  private channel(): { ws: WebSocket; attached: Attached } | null {
    for (const ws of this.ctx.getWebSockets()) {
      const attached = ws.deserializeAttachment() as Attached | null;
      if (ws.readyState === 1 && attached?.hello && Date.now() - this.seen(ws) < AGENT_GONE_MS) return { ws, attached };
    }
    return null;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const requestId = requestIdOf(request);
    if (pathname === "/work") return this.work(request);
    if (pathname === "/status") return successResponse(await this.status(), requestId);
    if (pathname === "/revoke") return this.revoke(requestId);
    if (pathname === "/end") {
      // Its row says that it is revoked, so nobody gets in again (ended.ts).
      await this.revoke(requestId);
      this.who = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return successResponse({ ended: true }, requestId);
    }

    const who = await this.known(request.headers.get("x-agent-id") ?? "", request.headers.get("x-agent-token-hash") ?? "");
    if (!who) {
      await request.body?.cancel().catch(() => undefined);
      return errorResponse("unauthenticated", "This agent is not known here", 401, requestId);
    }
    if (pathname === "/check") return successResponse({ agentId: who.agentId, tenantId: who.tenantId, transcode: this.channel()?.attached.hello?.transcode ?? false }, requestId);
    if (pathname === "/channel") return this.open(request, who, requestId);
    const stream = STREAM_RE.exec(pathname);
    if (stream) return this.stream(request, stream[1]!, requestId);
    return errorResponse("not_found", "No such route", 404, requestId);
  }

  // ── the channel ───────────────────────────────────────────────────────────

  private async open(request: Request, who: Who, requestId: string): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return errorResponse("unsupported", "This is a WebSocket", 426, requestId);
    // The row is asked too: it is what people see.
    if (!(await homeAgentIdentity(this.env, who.agentId))) return errorResponse("unauthenticated", "This agent is not known here", 401, requestId);
    if (await this.ctx.storage.get(REVOKED)) return errorResponse("unauthenticated", "This agent is not known here", 401, requestId);
    const { 0: client, 1: server } = new WebSocketPair();
    // One channel each: the newest is the one the machine is at the end of.
    for (const old of this.ctx.getWebSockets()) this.drop(old, AGENT_CLOSE.replaced, "replaced");
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ since: Date.now(), seenAt: 0, hello: null } satisfies Attached);
    await this.ctx.storage.setAlarm(Date.now() + CHECK_EVERY_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attached = ws.deserializeAttachment() as Attached | null;
    if (typeof message !== "string" || message.length > 1024 * 1024 || !attached) return this.drop(ws, AGENT_CLOSE.badHello, "bad message");
    if (!attached.hello) {
      const hello = readHello(message);
      if (!hello) return this.drop(ws, AGENT_CLOSE.badHello, "update the agent");
      const now = Date.now();
      ws.serializeAttachment({ ...attached, hello, seenAt: now } satisfies Attached);
      ws.send(JSON.stringify({ type: "welcome" }));
      const { version, system, ...abilities } = hello;
      await this.record({ version, system, abilities: JSON.stringify(abilities), last_seen_at: now, updated_at: now });
      const who = this.who ?? (await this.ctx.storage.get<Who>(WHO));
      if (who) await AgentSession.arrived(this.env, who.tenantId, who.agentId).catch(() => undefined);
      return;
    }
    const m = parsed(message);
    const p = m?.type === "result" && typeof m.id === "string" ? this.pending.get(m.id) : undefined;
    // An answer to something nobody waits for any more, or that is another socket's.
    if (!m || !p || p.socket !== ws) return;
    if (m.ok === true) return p.settle(Response.json({ ok: true, value: m.value ?? null }));
    p.settle(failed(ERROR_CODES.includes(m.code as AgentErrorCode) ? (m.code as AgentErrorCode) : "unavailable", typeof m.message === "string" ? m.message.replace(/[^\x20-\x7e]/g, " ").slice(0, 200) : "the agent failed"));
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.drop(ws, code >= 3000 && code < 5000 ? code : 1000, "");
    await this.left(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.drop(ws, 1011, "");
    await this.left(ws);
  }

  /** Ends a socket, and tells whoever waited for something from it. */
  private drop(ws: WebSocket, code: number, reason: string): void {
    for (const p of [...this.pending.values()]) if (p.socket === ws) {
      p.settle(failed(code === AGENT_CLOSE.revoked ? "revoked" : "unavailable", "the agent's connection was cut"));
      p.end();
    }
    try {
      ws.close(code, reason);
    } catch {
      // It was closed already.
    }
  }

  private async left(ws: WebSocket): Promise<void> {
    const attached = ws.deserializeAttachment() as Attached | null;
    if (attached?.hello && !(await this.ctx.storage.get(REVOKED))) await this.record({ last_seen_at: this.seen(ws), updated_at: Date.now() });
  }

  /** The agent's row, for people. The channel works without it. */
  private async record(patch: Record<string, string | number | null>): Promise<void> {
    try {
      const who = this.who ?? (await this.ctx.storage.get<Who>(WHO));
      const ctx = who && (await contextForTenant(this.env, who.tenantId, "internal:agent-session"));
      if (who && ctx) await controlScope(this.env, ctx).update("home_agent", { id: who.agentId, state: "active" }, patch);
    } catch (err) {
      console.warn(JSON.stringify({ level: "warn", msg: "agent.record_failed", error: err instanceof Error ? err.name : "unknown" }));
    }
  }

  /** While somebody is connected: notices a machine that went without a word, and writes down that it was seen. */
  async alarm(): Promise<void> {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const attached = ws.deserializeAttachment() as Attached | null;
      if (now - this.seen(ws) >= AGENT_GONE_MS) {
        this.drop(ws, 1001, "no sign of life");
        await this.left(ws);
      } else if (attached?.hello && now - attached.seenAt >= SEEN_EVERY_MS) {
        ws.serializeAttachment({ ...attached, seenAt: now } satisfies Attached);
        await this.record({ last_seen_at: now });
      }
    }
    if (this.ctx.getWebSockets().some((w) => w.readyState === 1)) await this.ctx.storage.setAlarm(now + CHECK_EVERY_MS);
  }

  private async status(): Promise<AgentStatus> {
    const c = this.channel();
    return { online: c !== null, lastSeenAt: c ? this.seen(c.ws) : null, hello: c?.attached.hello ?? null };
  }

  /** From here on its token is worth nothing, whatever it is in the middle of. */
  private async revoke(requestId: string): Promise<Response> {
    await this.ctx.storage.put(REVOKED, true);
    for (const ws of this.ctx.getWebSockets()) this.drop(ws, AGENT_CLOSE.revoked, "revoked");
    return successResponse({ revoked: true }, requestId);
  }

  // ── work ──────────────────────────────────────────────────────────────────

  /**
   * One thing asked of the agent. `x-agent-work` says what, encoded for a
   * header; the body is what the agent is to fetch. Answers `{ok, value}` or
   * `{ok: false, code}` as JSON, or, when the agent answers with bytes, those,
   * with `x-agent-bytes`. Always 200: a failure here is the agent's, not ours.
   */
  private async work(request: Request): Promise<Response> {
    const refuse = async (r: Response) => {
      await request.body?.cancel().catch(() => undefined);
      return r;
    };
    if (await this.ctx.storage.get(REVOKED)) return refuse(failed("revoked", "the agent was revoked"));
    const c = this.channel();
    if (!c) return refuse(failed("unavailable", "the agent is not connected"));
    if (this.pending.size >= MAX_WORK) return refuse(failed("busy", "the agent has enough to do"));
    const { op, args, timeoutMs } = JSON.parse(decodeURIComponent(request.headers.get("x-agent-work")!)) as Pick<AgentWork, "op" | "args" | "timeoutMs">;
    const id = crypto.randomUUID();
    return new Promise<Response>((resolve) => {
      let answered = false;
      const p: Pending = {
        socket: c.ws,
        body: request.body,
        bodyBytes: Number(request.headers.get("x-agent-body-bytes") ?? 0),
        type: request.headers.get("content-type") ?? "application/octet-stream",
        sending: false,
        cut: new AbortController(),
        most: Number(request.headers.get("x-agent-most-bytes")) || MOST_BYTES,
        settle: (r, more = false) => {
          if (answered) return;
          answered = true;
          resolve(r);
          if (!more) p.end();
        },
        end: () => {
          if (!this.pending.delete(id)) return;
          clearTimeout(timer);
          clearInterval(watch);
          // Bytes that were never fetched must not hold the caller's request open.
          p.body?.cancel().catch(() => undefined);
          p.cut.abort();
        },
      };
      const tell = (m: unknown) => {
        try {
          c.ws.send(JSON.stringify(m));
        } catch {
          p.settle(failed("unavailable", "the agent's connection was cut"));
        }
      };
      // For all of it: an agent that begins to answer and stops holds nobody up either.
      const timer = setTimeout(() => {
        p.settle(failed("unavailable", "the agent took too long"));
        p.end();
        tell({ type: "cancel", id });
      }, timeoutMs);
      // A machine that was closed or unplugged sends no goodbye.
      const watch = setInterval(() => {
        if (Date.now() - this.seen(c.ws) >= AGENT_GONE_MS) this.drop(c.ws, 1001, "no sign of life");
      }, 10_000);
      this.pending.set(id, p);
      tell({ type: "work", id, op, args, timeoutMs } satisfies AgentWork);
    });
  }

  /** The agent fetches what goes with its work, or sends what came of it. */
  private async stream(request: Request, id: string, requestId: string): Promise<Response> {
    const p = this.pending.get(id);
    const gone = () => errorResponse("not_found", "Nobody is waiting for this", 404, requestId);
    if (request.method === "GET") {
      if (!p?.body) return gone();
      const { readable, writable } = pipe();
      p.body.pipeTo(writable, { signal: p.cut.signal }).catch(() => undefined);
      p.body = null;
      return new Response(readable, { headers: { "content-type": p.type, "x-agent-body-bytes": String(p.bodyBytes), "cache-control": "no-store" } });
    }
    if (request.method !== "PUT") return errorResponse("unsupported", "Method not allowed", 405, requestId);
    if (!p || p.sending || !request.body) {
      await request.body?.cancel().catch(() => undefined);
      return gone();
    }
    p.sending = true;
    // More than was asked for would fill the memory of whoever reads it. A body with a
    // length can have no more than that; one without is counted.
    const length = Number(request.headers.get("content-length"));
    const { readable, writable } = length > 0 && length <= p.most ? pipe() : pipeOf(p.most);
    const headers = new Headers({ "content-type": "application/octet-stream", "x-agent-bytes": "1" });
    for (const h of ["x-agent-sha256", "x-agent-value"]) {
      const v = request.headers.get(h);
      if (v && v.length <= 4096) headers.set(h, v);
    }
    p.settle(new Response(readable, { headers }), true);
    try {
      await request.body.pipeTo(writable, { signal: p.cut.signal });
      return new Response(null, { status: 204 });
    } catch {
      return errorResponse("aborted", "Whoever asked for this has left", 409, requestId);
    } finally {
      p.end();
    }
  }
}
