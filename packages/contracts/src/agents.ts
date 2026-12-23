// Home agents (home-agent epic, PXG): a program somebody runs at home. The first
// part is what people see through the API; the second is what the agent and
// PixelRoll say to each other over the agent's own connections.

/** What an agent says it can do. It says so itself, so it is shown and never trusted. */
export interface AgentAbilities {
  /** The folders its user offers: a name, never a path. */
  folders: AgentFolder[];
  /** A machine-learning server is set up there. */
  ml: boolean;
  /** It takes on videos that are too large for PixelRoll. */
  transcode: boolean;
}

export interface AgentFolder {
  name: string;
  kind: "local" | "smb" | "sftp";
  readOnly: boolean;
}

/** GET …/storage/agents */
export interface HomeAgent extends AgentAbilities {
  id: string;
  name: string;
  /** Its channel is open and it answered within the last minute or so. */
  online: boolean;
  version: string | null;
  /** "linux-arm64", "windows-amd64" … */
  system: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

/** POST …/storage/agents:pair: a code to type in on the machine. It is shown once. */
export interface AgentPairing {
  code: string;
  name: string;
  expiresAt: string;
}

// ── between the agent and PixelRoll ────────────────────────────────────────

export const AGENT_PROTOCOL = 1;
/** The agent says "ping" this often. The answer costs PixelRoll nothing and wakes nothing. */
export const AGENT_PING_SECONDS = 25;
/** An agent that has not said it for this long is not there. */
export const AGENT_GONE_MS = 75_000;
/** The most bytes in one piece of a file on its way from an agent: it holds a piece in memory. */
export const AGENT_PIECE_BYTES = 8 * 1024 * 1024;

/** Codes with which PixelRoll ends a channel for good. After any other the agent comes back. */
export const AGENT_CLOSE = { replaced: 4001, badHello: 4002, revoked: 4003 } as const;

/** The answer to a pairing code. The token is in no other answer, ever. */
export interface AgentPaired {
  agentId: string;
  name: string;
  token: string;
}

export interface AgentHello extends AgentAbilities {
  type: "hello";
  protocol: number;
  version: string;
  system: string;
}

/** PixelRoll asks for something. The bytes that go with it are at /v1/agents/streams/{id}. */
export interface AgentWork {
  type: "work";
  id: string;
  op: string;
  args: Record<string, unknown>;
  timeoutMs: number;
}

export type AgentErrorCode = "not_found" | "invalid" | "conflict" | "quota" | "refused" | "busy" | "unavailable" | "changed";

export type AgentResult = { type: "result"; id: string } & ({ ok: true; value: unknown } | { ok: false; code: AgentErrorCode; message: string });
