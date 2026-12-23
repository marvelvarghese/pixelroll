import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { contextForTenant, controlScope, indexScope, newId } from "@saas/photos-db";
import { route as photos } from "@photos-worker/router";
import { AiRunner } from "@photos-worker/ai/ai-runner";
import { PeopleIndex } from "@photos-worker/ai/people-index";
import { enqueueAi } from "@photos-worker/ai/enqueue";
import { route as gateway } from "@immich-gateway-worker/router";
import { handleAiCustody } from "@integrations-worker/ai-custody";
import { d1 } from "./d1-sqlite";
import mlFaces from "./fixtures/immich-ml-faces.json";
import mlOcr from "./fixtures/immich-ml-ocr.json";

// Photo AI end to end: photos-worker with its AiRunner, the real custody code
// of integrations-worker, and the Immich gateway, on SQLite. Only the storage
// provider, the Images binding and the models are stand-ins. The two immich-ml
// fixtures are real answers of Immich v4.0.1's machine-learning server to the
// probe's own pictures; with IMMICH_ML_URL set, `ml.test` is that server.

export const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const ORG_UUID = "588df0a7-5520-4f96-a6bf-0da326e9daa0";
export const OTHER_ORG = "org_11111111111111111111111111111111";
const OTHER_UUID = "11111111-1111-1111-1111-111111111111";
export const OWNER = "usr_b955a0c7cd3c4539b6b80766c54d179f";
export const VIEWER = "usr_00000000000000000000000000000002";
/** Runs the workspace, and is in nobody's library. */
export const ADMIN = "usr_00000000000000000000000000000004";
export const STRANGER = "usr_00000000000000000000000000000003";

const ROLES: Record<string, { uuid: string; role: string }> = {
  [OWNER]: { uuid: ORG_UUID, role: "owner" },
  [VIEWER]: { uuid: ORG_UUID, role: "viewer" },
  [ADMIN]: { uuid: ORG_UUID, role: "admin" },
  [STRANGER]: { uuid: OTHER_UUID, role: "owner" },
};

const membership = {
  fetch: async (_u: string, init?: RequestInit) => {
    const { subject } = JSON.parse(String(init?.body)) as { subject: { id: string } };
    const r = ROLES[subject.id];
    return Response.json({ data: { memberships: r ? [{ kind: "role_assignment", role: r.role, scope: { kind: "organization", orgId: r.uuid } }] : [] } });
  },
} as unknown as Fetcher;

const PLATFORM = { version: 1, migrations: [{ id: "240", context: "integrations", path: "240_integrations_ai_grants/up.sql", checksum: "", description: "" }] };

export interface ModelCall {
  host: string;
  path: string;
  headers: Headers;
  redirect: string | undefined;
  /** The JSON sent, or the form's `entries`. */
  body: Record<string, unknown>;
  /** The picture sent, as text: the Images stand-in writes what it was made from. */
  picture: string;
}
export type Model = (c: ModelCall) => Response | Promise<Response>;

/** Models by host, reached through global fetch. */
export const models = new Map<string, Model>();
export const calls: ModelCall[] = [];
const realFetch = globalThis.fetch;

export function useModels(): void {
  beforeAll(() => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      const model = models.get(u.host);
      if (!model) throw new TypeError("no such host");
      const headers = new Headers(init?.headers);
      let body: Record<string, unknown>;
      let picture: string;
      if (init?.body instanceof FormData) {
        body = JSON.parse(String(init.body.get("entries")));
        picture = Buffer.from(await (init.body.get("image") as unknown as Blob).arrayBuffer()).toString("latin1");
      } else {
        body = JSON.parse(String(init?.body));
        const data = /(?:data:image\/jpeg;base64,|"data":")([A-Za-z0-9+/=]+)"/.exec(String(init?.body))?.[1] ?? "";
        picture = Buffer.from(data, "base64").toString("latin1");
      }
      const call = { host: u.host, path: u.pathname, headers, redirect: init?.redirect, body, picture };
      calls.push(call);
      if (u.host === "ml.test" && process.env.IMMICH_ML_URL) return realFetch(`${process.env.IMMICH_ML_URL}${u.pathname}`, { method: "POST", body: init!.body as FormData });
      return model(call);
    }) as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });
  beforeEach(() => {
    models.clear();
    calls.length = 0;
    models.set("ml.test", immichMl);
  });
}

export const immichMl: Model = (c) => ("ocr" in c.body ? Response.json(mlOcr) : Response.json(mlFaces));

/** A chat server that reads the probe's text and answers about everything else with `say`. */
export function chat(say: (c: ModelCall, task: "caption" | "ocr") => unknown = () => ({ caption: "A dog on a beach", tags: ["dog", "beach"] })): Model {
  return (c) => {
    const task = JSON.stringify(c.body).includes("Copy out all the text") ? "ocr" : "caption";
    const probe = !c.picture.startsWith("JPEG:");
    const answer = probe ? (task === "ocr" ? { text: "PIXELROLL 4827" } : { caption: "Black text on white", tags: [] }) : say(c, task);
    return answer instanceof Response ? answer : Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer) } }] });
  };
}

interface Alarmed {
  fetch(r: Request): Promise<Response>;
  alarm(): Promise<void>;
}

/** Durable Objects of one class, whose alarms go off when a test says so. */
function objects(make: (ctx: never) => Alarmed) {
  const all = new Map<string, { runner: Alarmed; alarm: number | null; remake: () => Alarmed }>();
  const at = (name: string) => {
    let o = all.get(name);
    if (!o) {
      const m = new Map<string, unknown>();
      const slot = { alarm: null as number | null } as { runner: Alarmed; alarm: number | null; remake: () => Alarmed };
      const storage = {
        get: async (k: string) => structuredClone(m.get(k)),
        put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)),
        delete: async (k: string) => m.delete(k),
        list: async ({ prefix }: { prefix: string }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
        getAlarm: async () => slot.alarm,
        setAlarm: async (t: number) => void (slot.alarm = t),
      };
      slot.remake = () => make({ storage } as never);
      slot.runner = slot.remake();
      all.set(name, (o = slot));
    }
    return o;
  };
  return {
    ns: { idFromName: (n: string) => n, get: (n: string) => ({ fetch: (u: string, init?: RequestInit) => at(n).runner.fetch(new Request(u, init)) }) } as unknown as DurableObjectNamespace,
    /** Fires alarms due within `ahead` ms, until none is. */
    async run(ahead = 0, rounds = 50) {
      for (let i = 0; i < rounds; i++) {
        const due = [...all.values()].filter((o) => o.alarm !== null && o.alarm <= Date.now() + ahead);
        if (due.length === 0) return;
        for (const o of due) {
          o.alarm = null;
          await o.runner.alarm();
        }
      }
      throw new Error("the objects never came to rest");
    },
    /** As a deploy or an eviction does: memory is gone, storage is not. */
    evict() {
      for (const o of all.values()) o.runner = o.remake();
    },
  };
}

export function aiWorld() {
  const shards = {
    DB_CONTROL: d1(photosControlManifest),
    DB_IDX_00: d1(photosIndexManifest),
    DB_IDX_01: d1(photosIndexManifest),
    DB_IDX_02: d1(photosIndexManifest),
    DB_IDX_03: d1(photosIndexManifest),
  };
  const platformDb = d1(PLATFORM as never);
  const integrationsEnv = { ENVIRONMENT: "t", PLATFORM_DB: platformDb, STORAGE_CREDENTIALS_KEY: "ab".repeat(32) };
  const integrations = {
    fetch: async (u: string, init?: RequestInit) => (await handleAiCustody(new URL(u).pathname, new Request(u, init), integrationsEnv as never, "req_t")) ?? new Response(null, { status: 404 }),
  } as unknown as Fetcher;
  /** What was read from storage, by path: how a test sees that no original was. */
  const reads: string[] = [];
  const hub = {
    fetch: async (_u: string, init?: RequestInit) => {
      const { replicas } = JSON.parse(String(init?.body)) as { replicas: { path: string }[] };
      reads.push(...replicas.map((r) => r.path));
      return new Response(`bytes of ${replicas[0]!.path}`);
    },
  } as unknown as Fetcher;
  const IMAGES = {
    input: (s: ReadableStream) => ({
      transform: (t: Record<string, unknown>) => ({
        output: async (o: { format: string }) => {
          const from = await new Response(s).text();
          return { response: () => new Response(`${o.format === "image/jpeg" ? "JPEG" : o.format}:${JSON.stringify(t)}:${from}`) };
        },
      }),
    }),
  };
  const env: Record<string, unknown> = { ENVIRONMENT: "t", ...shards, MEMBERSHIP_WORKER: membership, INTEGRATIONS_WORKER: integrations, STORAGE_HUB_WORKER: hub, IMAGES };
  const runner = objects((ctx) => new AiRunner(ctx, env as never));
  const grouping = objects((ctx) => new PeopleIndex(ctx, env as never));
  env.AI_RUNNER = runner.ns;
  env.PEOPLE_INDEX = grouping.ns;
  const gwEnv = {
    ENVIRONMENT: "t", IMMICH_LINKS_KEY: "5e".repeat(32), PUBLIC_GATEWAY_URL: "https://gw.test", CONSOLE_URL: "https://console.test", ...shards, MEMBERSHIP_WORKER: membership,
    PHOTOS_WORKER: { fetch: (u: string, init?: RequestInit) => photos(new Request(u, init), env as never) } as unknown as Fetcher,
  };

  const api = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown, who: { actor?: string; org?: string } = {}) => {
    const res = await photos(
      new Request(`https://photos.internal/v1/organizations/${who.org ?? ORG}/photos${path}`, {
        method,
        headers: { "x-actor-subject-id": who.actor ?? OWNER, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env as never,
    );
    const text = await res.text();
    const parsed = (text ? JSON.parse(text) : {}) as { data: T; error?: { code: string; message: string; details: Record<string, unknown> } };
    return { status: res.status, data: parsed.data, error: parsed.error, text };
  };

  /** A photo as the pipeline leaves it: an original and a preview, on one connection. */
  const photo = async (tenantId: string, libraryId: string, over: Record<string, string | number | null> = {}, preview = true): Promise<string> => {
    const ctx = (await contextForTenant(env as never, tenantId, "test"))!;
    const s = indexScope(env as never, ctx);
    const id = newId("ast");
    const now = Date.now();
    await s.insert("photos_asset", {
      id, library_id: libraryId, owner_id: OWNER, checksum_sha1: id.slice(4).toLowerCase().padEnd(40, "0"), kind: "image", mime: "image/jpeg", size_bytes: 10,
      taken_at: now, replica_state: "ok", pipeline_state: "done", created_at: now, updated_at: now, ...over,
    });
    const rep = { connection_id: "con_1", checksum_kind: "etag", size_bytes: 1, state: "ok", created_at: now };
    await s.insert("photos_replica", { id: newId("rep"), asset_id: id, path: `original/${id}.jpg`, ...rep });
    if (preview) {
      const drv = newId("drv");
      await s.insert("photos_derivative", { id: drv, asset_id: id, kind: "preview", mime: "image/webp", created_at: now });
      await s.insert("photos_replica", { id: newId("rep"), derivative_id: drv, path: `.photos/${id}/preview.webp`, ...rep });
    }
    return id;
  };

  const setup = async (org = ORG, actor = OWNER) => {
    const t = (await api<{ tenant: { id: string }; libraries: { id: string }[] }>("POST", "/tenants", undefined, { org, actor })).data;
    return { tenantId: t.tenant.id, libraryId: t.libraries[0]!.id };
  };

  const platform = (path: string, init: RequestInit = {}, who = { actor: OWNER, email: "me@example.com" }) =>
    gateway(new Request(`https://immich-gateway.internal/v1/organizations/${ORG}${path}`, { ...init, headers: { "x-actor-subject-id": who.actor, "x-actor-email": who.email, "content-type": "application/json" } }), gwEnv as never);
  const app = (path: string, init: RequestInit = {}) => gateway(new Request(`https://gw.test/s/home/api${path}`, init), gwEnv as never);
  /** Signs the Immich app in on a new virtual server; gives its way of calling. */
  let home: Promise<{ id: string }> | null = null;
  const phone = async (who = { actor: OWNER, email: "me@example.com" }) => {
    const server = await (home ??= (async () => ((await (await platform("/immich-servers", { method: "POST", body: JSON.stringify({ name: "Home", slug: "home" }) })).json()) as { data: { id: string } }).data)());
    const pw = ((await (await platform(`/immich-servers/${server.id}/app-passwords`, { method: "POST", body: "{}" }, who)).json()) as { data: { password: string } }).data.password;
    const login = (await (await app("/auth/login", { method: "POST", body: JSON.stringify({ email: who.email, password: pw }) })).json()) as { accessToken: string };
    return async <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => {
      const res = await app(path, { method, headers: { authorization: `Bearer ${login.accessToken}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await res.text();
      return { status: res.status, text, type: res.headers.get("content-type"), json: (/^[[{"]/.test(text) && !text.includes("\n{") ? JSON.parse(text) : null) as T };
    };
  };

  return {
    env, api, photo, setup, platform, app, phone, grouping, reads, runner, platformDb,
    enqueue: (tenantId: string, assetId: string) => enqueueAi(env as never, tenantId, assetId),
    control: async (tenantId: string) => controlScope(env as never, (await contextForTenant(env as never, tenantId, "test"))!),
    index: async (tenantId: string) => indexScope(env as never, (await contextForTenant(env as never, tenantId, "test"))!),
  };
}

export type World = ReturnType<typeof aiWorld>;

export const ML = { provider: "immich-ml", fields: { url: "https://ml.test", auth: "bearer", apiKey: "ml-secret" } };
export const VLM = { provider: "openai-compatible", fields: { url: "https://llm.test/v1", auth: "bearer", apiKey: "llm-secret" }, models: { caption: "gemma4", ocr: "gemma4" } };

export async function connect(w: World, body: unknown, who?: { actor?: string; org?: string }): Promise<{ id: string } & Record<string, never>> {
  const r = await w.api<{ id: string }>("POST", "/ai/connections", body, who);
  if (r.status !== 201) throw new Error(`connect: ${r.status} ${r.text}`);
  return r.data as never;
}
