import type { AiProviderField, AiProviderManifest, AiTask } from "@saas/contracts/photos-ai";
import { AGENT_RE, AT_HOME, homeEndpoint } from "./at-home.js";
import type { ChatVariant, Target } from "./model-calls.js";
import { safeEndpoint } from "./safe-endpoint.js";

// The AI providers a workspace can connect (ai-integrations design §4). One
// entry each: its manifest (what the console asks for), where it is called and
// with which headers. What a connection can do is never taken from here: the
// probe finds out. Model names were checked against each provider's own docs in
// December 2026; a person can type any other.

export interface Provider {
  manifest: AiProviderManifest;
  protocol: Target["protocol"];
  tokenParam?: Target["tokenParam"];
  /** Ways of asking, the best first; the probe keeps the first that is accepted. */
  variants: ChatVariant[];
  /** For an address typed in: whether the host is this provider's. */
  hosts?: (host: string) => boolean;
  /** Where it is called: fixed, or from what was typed in. */
  endpoint(f: Record<string, string>): string;
  headers(secrets: Record<string, string>): Record<string, string>;
}

const VISION: AiTask[] = ["caption", "ocr"];
const both = (d: string, suggestions: string[] = [d]) => ({ caption: { default: d, suggestions }, ocr: { default: d, suggestions } });

const URL_FIELD = (label: string, placeholder: string, help: string): AiProviderField => ({ key: "url", label, secret: false, required: true, placeholder, help });

/** How a server a person runs is protected. */
const AUTH: Record<string, { label: string; fields: AiProviderField[]; headers(s: Record<string, string>): Record<string, string> }> = {
  access: {
    label: "Cloudflare Access service token",
    fields: [
      { key: "accessClientId", label: "Access client ID", secret: true, required: true, placeholder: "….access" },
      { key: "accessClientSecret", label: "Access client secret", secret: true, required: true, placeholder: "" },
    ],
    headers: (s) => ({ "cf-access-client-id": s.accessClientId!, "cf-access-client-secret": s.accessClientSecret! }),
  },
  bearer: {
    label: "API key (bearer token)",
    fields: [{ key: "apiKey", label: "API key", secret: true, required: true, placeholder: "" }],
    headers: (s) => ({ authorization: `Bearer ${s.apiKey!}` }),
  },
  basic: {
    label: "User name and password",
    fields: [
      { key: "username", label: "User name", secret: true, required: true, placeholder: "" },
      { key: "password", label: "Password", secret: true, required: true, placeholder: "" },
    ],
    headers: (s) => ({ authorization: `Basic ${btoa(`${s.username!}:${s.password!}`)}` }),
  },
  none: { label: "None: anyone with the address can use it", fields: [], headers: () => ({}) },
};

function authFields(kinds: string[]): AiProviderField[] {
  return [
    { key: "auth", label: "Protected by", secret: false, required: true, placeholder: "", options: kinds.map((k) => ({ value: k, label: AUTH[k]!.label })) },
    ...kinds.flatMap((k) => AUTH[k]!.fields.map((f) => ({ ...f, when: { key: "auth", in: [k] } }))),
  ];
}

/** The auth used is known by which secrets were stored. */
function authHeaders(s: Record<string, string>): Record<string, string> {
  const kind = Object.values(AUTH).find((a) => a.fields.length > 0 && a.fields.every((f) => s[f.key]));
  return kind ? kind.headers(s) : {};
}

const bearer = (s: Record<string, string>) => ({ authorization: `Bearer ${s.apiKey!}` });
const KEY_FIELD = (placeholder: string, help?: string): AiProviderField => ({ key: "apiKey", label: "API key", secret: true, required: true, placeholder, ...(help ? { help } : {}) });

/** A company's API at one address, with a key: the same shape for all of them. */
function hosted(
  m: Pick<AiProviderManifest, "id" | "displayName" | "models" | "notes"> & { key: AiProviderField },
  at: string,
  rest: Pick<Provider, "variants"> & Partial<Pick<Provider, "protocol" | "tokenParam" | "headers">>,
): Provider {
  const { key, ...manifest } = m;
  return { manifest: { ...manifest, kind: "hosted", tasks: VISION, fields: [key], coldStart: false }, protocol: "openai", endpoint: () => at, headers: bearer, ...rest };
}

/**
 * A server on a rented GPU: an OpenAI-compatible one such as vLLM for captions
 * and text, at an address the renter knows. Starting one takes minutes, and it
 * answers with an error until then, so it is waited for.
 */
const RENTED: Pick<Provider, "protocol" | "tokenParam" | "variants"> = { protocol: "openai", tokenParam: "max_tokens", variants: [{ schema: true }, {}] };
const RENTED_MODELS = both("Qwen/Qwen3-VL-8B-Instruct", ["Qwen/Qwen3-VL-8B-Instruct", "google/gemma-4-26B-A4B-it"]);

/** The names a provider gives its machines; anything else is some other host and belongs under "OpenAI-compatible server". */
const under = (...zones: string[]) => (host: string) => zones.some((z) => host.endsWith(`.${z}`));

const IMMICH_MODELS = {
  faces: { default: "buffalo_l", suggestions: ["buffalo_l", "buffalo_m", "buffalo_s", "antelopev2"] },
  ocr: { default: "PP-OCRv5_mobile", suggestions: ["PP-OCRv5_mobile", "PP-OCRv5_server", "LATIN__PP-OCRv5_mobile", "EN__PP-OCRv5_mobile", "PP-OCRv6_small"] },
};

const ALL: Provider[] = [
  {
    manifest: {
      id: "immich-ml",
      displayName: "Immich machine learning",
      kind: "self_hosted",
      tasks: ["faces", "ocr"],
      fields: [URL_FIELD("Server address", "https://ml.example.com", "The address of Immich's machine-learning container, reachable over https, for example through a Cloudflare Tunnel."), ...authFields(["access", "bearer", "basic", "none"])],
      models: IMMICH_MODELS,
      coldStart: true,
      notes: "Finds faces and reads text on a machine you run. The server has no sign-in of its own, so put one in front of it.",
    },
    protocol: "immich-ml",
    variants: [{}],
    endpoint: (f) => f.url ?? "",
    headers: authHeaders,
  },
  {
    manifest: {
      id: AT_HOME,
      displayName: "Immich machine learning at home",
      kind: "self_hosted",
      tasks: ["faces", "ocr"],
      fields: [{ key: "agentId", label: "Home agent", secret: false, required: true, placeholder: "", help: "The computer that runs the PixelRoll agent and can reach the machine-learning server. Nothing has to be opened to the internet." }],
      models: IMMICH_MODELS,
      coldStart: true,
      notes: "Finds faces and reads text on a machine in your home network, through the PixelRoll agent. Photos wait while it is off.",
    },
    protocol: "immich-ml",
    variants: [{}],
    endpoint: (f) => homeEndpoint(f.agentId ?? ""),
    headers: () => ({}),
  },
  {
    manifest: {
      id: "openai-compatible",
      displayName: "OpenAI-compatible server",
      kind: "self_hosted",
      tasks: VISION,
      fields: [URL_FIELD("Base address", "https://models.example.com/v1", "Up to and including /v1. Ollama, vLLM, LM Studio and LocalAI all have one."), ...authFields(["bearer", "access", "basic", "none"])],
      models: both("gemma4", ["gemma4", "qwen3-vl"]),
      coldStart: true,
      notes: "Ollama, vLLM, LM Studio, LocalAI or any server that speaks the same API. The model has to accept images.",
    },
    protocol: "openai",
    tokenParam: "max_tokens",
    variants: [{ schema: true }, {}],
    endpoint: (f) => f.url ?? "",
    headers: authHeaders,
  },
  {
    manifest: {
      id: "workers-ai",
      displayName: "Cloudflare Workers AI",
      kind: "hosted",
      tasks: VISION,
      fields: [
        { key: "accountId", label: "Account ID", secret: false, required: true, placeholder: "32 letters and digits", help: "On the Workers & Pages overview of your own Cloudflare account." },
        KEY_FIELD("", "An API token with the Workers AI Read and Workers AI Edit permissions."),
      ],
      models: both("@cf/google/gemma-4-26b-a4b-it", ["@cf/google/gemma-4-26b-a4b-it", "@cf/qwen/qwen3.8-27b", "@cf/meta/llama-4-scout-17b-16e-instruct"]),
      coldStart: false,
      notes: "Runs on your own Cloudflare account, which has a free daily allowance.",
    },
    protocol: "openai",
    tokenParam: "max_completion_tokens",
    variants: [{ schema: true }, {}],
    endpoint: (f) => `https://api.cloudflare.com/client/v4/accounts/${(f.accountId ?? "").toLowerCase()}/ai/v1`,
    headers: bearer,
  },
  hosted(
    { id: "openai", displayName: "OpenAI", key: KEY_FIELD("sk-…"), models: both("gpt-6-luna"), notes: "Billed by OpenAI to your own account." },
    "https://api.openai.com/v1",
    // Reasoning is on by default there, and describing a photo does not need it. Older models refuse the setting.
    { tokenParam: "max_completion_tokens", variants: [{ schema: true, reasoning_effort: "none" }, { schema: true }, {}] },
  ),
  hosted(
    { id: "anthropic", displayName: "Anthropic", key: KEY_FIELD("sk-ant-…"), models: both("claude-haiku-5-5", ["claude-haiku-5-5", "claude-sonnet-5-6"]), notes: "Billed by Anthropic to your own account." },
    "https://api.anthropic.com/v1",
    { protocol: "anthropic", variants: [{ schema: true, effort: "low" }, { schema: true }, {}], headers: (s) => ({ "x-api-key": s.apiKey! }) },
  ),
  hosted(
    {
      id: "openrouter", displayName: "OpenRouter", key: KEY_FIELD("sk-or-…"), models: both("google/gemma-4-26b-a4b-it", ["google/gemma-4-26b-a4b-it", "openai/gpt-6-luna"]),
      notes: "Passes previews on to whichever company runs the model. Which ones may keep them is set in your OpenRouter privacy settings.",
    },
    "https://openrouter.ai/api/v1",
    { tokenParam: "max_tokens", variants: [{ schema: true }, {}] },
  ),
  hosted(
    {
      id: "huggingface", displayName: "Hugging Face", key: { ...KEY_FIELD("hf_…", "A fine-grained token with permission to make calls to Inference Providers."), label: "Access token" },
      models: both("Qwen/Qwen4-35B-A3B", ["Qwen/Qwen4-35B-A3B", "google/gemma-4-26B-A4B-it"]), notes: "Passes previews on to one of its inference providers. Add :provider after a model's name to choose which.",
    },
    "https://router.huggingface.co/v1",
    { tokenParam: "max_tokens", variants: [{ schema: true, reasoning_effort: "none" }, { schema: true }, {}] },
  ),
  {
    ...RENTED,
    manifest: {
      id: "runpod", displayName: "Runpod Serverless", kind: "rented_gpu", tasks: VISION, coldStart: true, models: RENTED_MODELS,
      fields: [{ key: "endpointId", label: "Endpoint ID", secret: false, required: true, placeholder: "abc123def456", help: "Of a serverless endpoint that runs the vLLM worker with a model that takes images." }, KEY_FIELD("rpa_…")],
      notes: "Wakes when there are photos and stops when there are none. The first call after a rest can fail while it loads the model; PixelRoll tries again.",
    },
    endpoint: (f) => `https://api.runpod.ai/v2/${(f.endpointId ?? "").toLowerCase()}/openai/v1`,
    headers: bearer,
  },
  {
    ...RENTED,
    manifest: {
      id: "modal", displayName: "Modal", kind: "rented_gpu", tasks: VISION, coldStart: true, models: RENTED_MODELS,
      fields: [
        URL_FIELD("Base address", "https://you--vllm-serve.us-east.modal.direct/v1", "Of your deployed vLLM server, up to and including /v1. It ends in modal.run or modal.direct."),
        { key: "modalKey", label: "Proxy token ID", secret: true, required: true, placeholder: "wk-…" },
        { key: "modalSecret", label: "Proxy token secret", secret: true, required: true, placeholder: "ws-…" },
      ],
      notes: "Runs a server you deployed on Modal, protected by a proxy token. Do not deploy it as unauthenticated.",
    },
    hosts: under("modal.run", "modal.direct"),
    endpoint: (f) => f.url ?? "",
    headers: (s) => ({ "modal-key": s.modalKey!, "modal-secret": s.modalSecret! }),
  },
  {
    ...RENTED,
    manifest: {
      id: "vast-ai", displayName: "Vast.ai", kind: "rented_gpu", tasks: VISION, coldStart: true, models: RENTED_MODELS,
      fields: [
        URL_FIELD("Base address", "https://four-random-words-here.trycloudflare.com/v1", "The Cloudflare tunnel of your instance's vLLM server, with /v1 at the end. An address with a port and a number cannot be used: it has no valid certificate."),
        KEY_FIELD("", "The password or token the instance was started with (WEB_PASSWORD or OPEN_BUTTON_TOKEN)."),
      ],
      notes: "Runs a server on a machine you rent. A quick tunnel's address changes with each instance; a named tunnel on your own domain keeps it.",
    },
    endpoint: (f) => f.url ?? "",
    headers: bearer,
  },
];

const BY_ID = new Map(ALL.map((p) => [p.manifest.id, p]));
export const AI_MANIFESTS: AiProviderManifest[] = ALL.map((p) => p.manifest);
export const aiProvider = (id: string): Provider | null => BY_ID.get(id) ?? null;

const SHAPES: Record<string, RegExp> = { accountId: /^[0-9a-f]{32}$/i, endpointId: /^[a-z0-9]{6,40}$/i, agentId: AGENT_RE };

/** Checks what was typed in; gives the address to call and the secrets to keep, or the problems by field. */
export function readFields(p: Provider, raw: unknown): { endpoint: string; host: string; secrets: Record<string, string> } | { problems: Record<string, string[]> } {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const problems: Record<string, string[]> = {};
  const values: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const f of p.manifest.fields) {
    if (f.when && !f.when.in.includes(values[f.when.key] ?? "")) continue;
    const v = typeof input[f.key] === "string" ? (input[f.key] as string).trim() : "";
    const value = v || (f.options ? f.options[0]!.value : "");
    if (!value) {
      if (f.required) problems[f.key] = ["Required"];
      continue;
    }
    if (value.length > 4096 || !/^[\x20-\x7e]+$/.test(value)) problems[f.key] = ["Has characters that cannot be used"];
    else if (f.options && !f.options.some((o) => o.value === value)) problems[f.key] = ["Not one of the choices"];
    else if (SHAPES[f.key] && !SHAPES[f.key]!.test(value)) problems[f.key] = ["Does not look right"];
    values[f.key] = value;
    if (f.secret) secrets[f.key] = value;
  }
  if (Object.keys(problems).length) return { problems };
  const safe = safeEndpoint(p.endpoint(values));
  if (!safe.ok) return { problems: { [p.manifest.fields[0]!.key]: [safe.problem] } };
  if (p.hosts && !p.hosts(safe.host)) return { problems: { [p.manifest.fields[0]!.key]: [`Is not one of ${p.manifest.displayName}'s addresses`] } };
  return { endpoint: safe.url, host: safe.host, secrets };
}

/** Model names by task: what was asked for, or the suggestion. Null when one is not a name. */
export function readModels(p: Provider, raw: unknown, current: Partial<Record<AiTask, string>> = {}): Partial<Record<AiTask, string>> | null {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Partial<Record<AiTask, string>> = {};
  for (const t of p.manifest.tasks) {
    const v = input[t] === undefined || input[t] === "" ? (current[t] ?? p.manifest.models[t]?.default) : input[t];
    if (typeof v !== "string" || !/^[\w@][\w@./:+-]{0,199}$/.test(v)) return null;
    out[t] = v;
  }
  return out;
}

export function targetOf(p: Provider, endpoint: string, secrets: Record<string, string>, model: string, variant: number): Target {
  return {
    protocol: p.protocol,
    endpoint,
    headers: p.headers(secrets),
    model,
    ...(p.tokenParam ? { tokenParam: p.tokenParam } : {}),
    variant: p.variants[variant] ?? p.variants.at(-1)!,
  };
}

/** What results are filed under: the same model reached another way is still that model's work. */
export const modelId = (provider: string, model: string): string => `${provider === AT_HOME ? "immich-ml" : provider}:${model}`;
