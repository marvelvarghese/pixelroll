// Cloudflare's WebSockets for a Durable Object, as far as AgentSession uses
// them: a pair, sockets that are kept by the object's context, and the answer to
// "ping" that wakes nobody. The other end is the test's to play.

type Handlers = { webSocketMessage(ws: unknown, m: string): Promise<void>; webSocketClose(ws: unknown, code: number): Promise<void> };

export class FakeSocket {
  readyState = 1;
  private attached: unknown = null;
  /** What the other end was sent. */
  readonly got: string[] = [];
  closed: number | null = null;
  answeredAt: Date | null = null;
  peer!: FakeSocket;
  serializeAttachment = (v: unknown) => void (this.attached = structuredClone(v));
  deserializeAttachment = () => structuredClone(this.attached);
  send(m: string): void {
    if (this.readyState !== 1) throw new Error("the socket is closed");
    this.peer.got.push(m);
    this.peer.onsent?.(m);
  }
  onsent?: (m: string) => void;
  close(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = this.peer.readyState = 3;
    this.peer.closed = code;
  }
}

const g = globalThis as Record<string, unknown>;
g.WebSocketRequestResponsePair = class {};
g.WebSocketPair = class {
  0 = new FakeSocket();
  1 = new FakeSocket();
  constructor() {
    this[0].peer = this[1];
    this[1].peer = this[0];
  }
};
// Node's Response knows no 101 and no webSocket.
const NodeResponse = globalThis.Response;
g.Response = class extends NodeResponse {
  readonly webSocket: WebSocket | null;
  // Response.json() and fetch() still make Node's own.
  static override [Symbol.hasInstance](v: unknown): boolean {
    return v instanceof NodeResponse;
  }
  constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: FakeSocket }) {
    super(body, init?.status === 101 ? { ...init, status: 200 } : init);
    if (init?.status === 101) Object.defineProperty(this, "status", { value: 101 });
    this.webSocket = (init?.webSocket ?? null) as unknown as WebSocket | null;
  }
};

/** A Durable Object's context with sockets; they outlive the object, as they do when it hibernates. */
export function socketContext(storage: object) {
  const s = storage as { sockets?: FakeSocket[] };
  const sockets = (s.sockets ??= []);
  return {
    storage,
    setWebSocketAutoResponse: () => undefined,
    getWebSocketAutoResponseTimestamp: (ws: FakeSocket) => ws.answeredAt,
    getWebSockets: () => sockets.filter((x) => x.readyState !== 3),
    acceptWebSocket: (ws: FakeSocket) => void sockets.push(ws),
  };
}

/** The agent's end of a channel: `hears` is called with each message, `says` sends one. */
export function agentEnd(client: FakeSocket, object: () => Handlers) {
  return {
    socket: client,
    says: (m: unknown) => object().webSocketMessage(client.peer, typeof m === "string" ? m : JSON.stringify(m)),
    pings: () => void (client.peer.answeredAt = new Date(Date.now())),
    leaves: async (code = 1006) => {
      client.close(code);
      await object().webSocketClose(client.peer, code);
    },
  };
}
