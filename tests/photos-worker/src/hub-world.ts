import type { StorageConnection } from "@saas/contracts/photos";
import { manifest as platformManifest } from "@saas/db/manifest";
import { photosControlManifest, photosIndexManifest } from "@saas/db/photos-manifest";
import { route as photos } from "@photos-worker/router";
import { AgentSession } from "@storage-hub-worker/agent-session";
import { ConnectionGovernor } from "@storage-hub-worker/connection-governor";
import { PlacementKeeper } from "@storage-hub-worker/keeper";
import { FileIndexer } from "@storage-hub-worker/file-indexer";
import { agentIsBack } from "@storage-hub-worker/home-agent";
import { scheduledCheck } from "@storage-hub-worker/probe";
import { PoolLedger } from "@storage-hub-worker/pool-ledger";
import { TransferQueue } from "@storage-hub-worker/transfer-queue";
import { UploadSession } from "@storage-hub-worker/upload-session";
import { route as hub } from "@storage-hub-worker/router";
import { fakeBox } from "../../storage-adapters/src/fakes/box";
import { fakeDrive } from "../../storage-adapters/src/fakes/drive";
import { fakeDropbox } from "../../storage-adapters/src/fakes/dropbox";
import { fakeOneDrive } from "../../storage-adapters/src/fakes/onedrive";
import { fakePCloud } from "../../storage-adapters/src/fakes/pcloud";
import { fakeWebDav } from "../../storage-adapters/src/fakes/webdav";
import { fakeS3 } from "../../storage-adapters/src/fakes/s3";
import { d1 } from "./d1-sqlite";
import { socketContext } from "./sockets";

// storage-hub-worker as deployed, for tests: the real routers and Durable
// Object on SQLite, with providers, custody, membership and mail faked. Time is
// the test's to move; global fetch is the providers.

export const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
export const OTHER_ORG = "org_688df0a755204f96a6bf0da326e9daa0";
export const orgUuid = (org: string) => org.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

/** usr_owner owns both workspaces, usr_admin administers and usr_viewer views the first. */
const ROLES: Record<string, string> = { usr_owner: "owner", usr_admin: "admin", usr_viewer: "viewer" };
const membership = {
  fetch: async (_u: string, init?: RequestInit) => {
    const { subject, orgId } = JSON.parse(String(init?.body)) as { subject: { id: string }; orgId: string };
    const role = subject.id === "usr_owner" || orgId === orgUuid(ORG) ? ROLES[subject.id] : undefined;
    return Response.json({ data: { memberships: role ? [{ kind: "role_assignment", role, scope: { kind: "organization", orgId } }] : [] } });
  },
} as unknown as Fetcher;

class DurableStorage {
  readonly data = new Map<string, unknown>();
  alarmAt: number | null = null;
  get = async (k: string) => structuredClone(this.data.get(k));
  put = async (k: string | Record<string, unknown>, v?: unknown) => {
    for (const [key, value] of typeof k === "string" ? [[k, v] as const] : Object.entries(k)) {
      if (value instanceof Uint8Array && value.byteLength > 2 * 1024 * 1024) throw new Error("the value is too large");
      this.data.set(key, structuredClone(value));
    }
  };
  delete = async (k: string | string[]) => (Array.isArray(k) ? k.filter((x) => this.data.delete(x)).length : this.data.delete(k));
  list = async ({ prefix }: { prefix: string }) => new Map([...this.data].filter(([k]) => k.startsWith(prefix)));
  getAlarm = async () => this.alarmAt;
  setAlarm = async (at: number) => void (this.alarmAt = at);
  deleteAlarm = async () => void (this.alarmAt = null);
  deleteAll = async () => {
    this.data.clear();
    this.alarmAt = null;
  };
}

type AnyObject = { fetch(r: Request): Promise<Response>; alarm?(): Promise<void> };

/** A Durable Object namespace whose alarms go off when the test's clock passes them. */
export function objects(make: (storage: DurableStorage) => AnyObject) {
  const all = new Map<string, { storage: DurableStorage; object: AnyObject }>();
  const ns = {
    idFromName: (n: string) => n,
    get: (n: string) => {
      if (!all.has(n)) {
        const storage = new DurableStorage();
        all.set(n, { storage, object: make(storage) });
      }
      return { fetch: (u: string, i?: RequestInit) => all.get(n)!.object.fetch(new Request(u, i?.body instanceof ReadableStream ? ({ ...i, duplex: "half" } as RequestInit) : i)) };
    },
  } as unknown as DurableObjectNamespace;
  /** Runs every alarm that is due; returns how many. */
  const ring = async (): Promise<number> => {
    let rang = 0;
    for (const { storage, object } of all.values()) {
      if (storage.alarmAt === null || storage.alarmAt > Date.now()) continue;
      storage.alarmAt = null;
      rang++;
      await object.alarm?.();
    }
    return rang;
  };
  /** Every object is put out of memory, and starts again from its storage. */
  const restart = () => {
    for (const o of all.values()) o.object = make(o.storage);
  };
  return { ns, all, ring, restart };
}

const realFetch = globalThis.fetch;
const realNow = Date.now;
let ahead = 0;
/** Moves the clock; timers are not touched. */
export function pass(ms: number): void {
  ahead += ms;
  Date.now = () => realNow() + ahead;
}
export function restoreGlobals(): void {
  globalThis.fetch = realFetch;
  Date.now = realNow;
  ahead = 0;
}

export interface Sent {
  templateKey: string;
  recipient: { address: string };
  idempotencyKey: string;
  orgId: string;
  templateData: Record<string, unknown>;
}

export async function hubWorld() {
  const s3 = fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret" });
  globalThis.fetch = s3.fetchFn as typeof fetch;
  const credentials = new Map<string, Record<string, unknown>>();
  const revoked: string[] = [];
  /** Answers in place of a mint, for a grant that was taken back. */
  const refuse = new Set<string>();
  const custody = {
    fetch: async (url: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { orgId: string; provider?: string; credentials: Record<string, string> };
      const p = new URL(url).pathname;
      if (p === "/v1/internal/storage-credentials") {
        const ref = `isc_${String(credentials.size + 1).padStart(32, "0")}`;
        const { endpoint, bucket, region = "auto", url: address, account, container } = b.credentials;
        const azure = b.provider === "azure-blob";
        const facts = azure ? { url: address, account, container } : { endpoint, bucket, region };
        credentials.set(`${b.orgId}:${ref}`, { kind: azure ? "account_key" : "s3", provider: b.provider, facts, ...(azure ? {} : { region }), ...b.credentials });
        return Response.json({ data: { ref, facts } }, { status: 201 });
      }
      const [, ref, action] = /storage-credentials\/(isc_\w+)\/(\w+)$/.exec(p)!;
      const c = credentials.get(`${b.orgId}:${ref}`);
      if (!c || revoked.includes(ref!)) return Response.json({ error: { code: "not_found", message: "No such credential" } }, { status: 404 });
      if (action === "revoke") return revoked.push(ref!), Response.json({ data: { ref } });
      if (refuse.has(ref!)) return Response.json({ error: { code: "connection_tripped", message: "The provider refused the stored grant; reconnect it" } }, { status: 409 });
      return Response.json({ data: { facts: {}, ...c } });
    },
  } as unknown as Fetcher;
  const mail: Sent[] = [];
  const notifications = {
    fetch: async (_u: string, i?: RequestInit) => {
      const m = JSON.parse(String(i?.body)) as Sent;
      mail.push(m);
      return Response.json({ data: { notification: { id: `ntf_${mail.length}` } } }, { status: 201 });
    },
  } as unknown as Fetcher;

  const env: Record<string, unknown> = {
    ENVIRONMENT: "t", MEMBERSHIP_WORKER: membership, INTEGRATIONS_WORKER: custody, NOTIFICATIONS_WORKER: notifications,
    PLATFORM_DB: d1(platformManifest as never),
    DB_CONTROL: d1(photosControlManifest), DB_IDX_00: d1(photosIndexManifest), DB_IDX_01: d1(photosIndexManifest), DB_IDX_02: d1(photosIndexManifest), DB_IDX_03: d1(photosIndexManifest),
  };
  ConnectionGovernor.check = scheduledCheck;
  AgentSession.arrived = agentIsBack;
  const governors = objects((storage) => new ConnectionGovernor({ storage } as never, env as never) as unknown as AnyObject);
  env.CONNECTION_GOVERNOR = governors.ns;
  const indexers = objects((storage) => new FileIndexer({ storage } as never, env as never) as unknown as AnyObject);
  env.FILE_INDEXER = indexers.ns;
  const queue = objects((storage) => new TransferQueue({ storage } as never, env as never) as unknown as AnyObject);
  env.TRANSFER_QUEUE = queue.ns;
  const keepers = objects((storage) => new PlacementKeeper({ storage } as never, env as never) as unknown as AnyObject);
  env.PLACEMENT_KEEPER = keepers.ns;
  const uploads = objects((storage) => new UploadSession({ storage } as never, env as never) as unknown as AnyObject);
  env.UPLOAD_SESSION = uploads.ns;
  const ledgers = objects((storage) => new PoolLedger({ storage } as never, env as never) as unknown as AnyObject);
  env.POOL_LEDGER = ledgers.ns;

  const sessions = objects((storage) => new AgentSession(socketContext(storage) as never, env as never) as unknown as AnyObject);
  env.AGENT_SESSION = sessions.ns;

  /** A connection to another provider, made as if someone had signed in. The fakes for it answer global fetch. */
  const connectTo = async (provider: "dropbox" | "onedrive" | "google-drive" | "box" | "webdav" | "pcloud", dav: { noEtag?: boolean } = {}) => {
    const fakes = { dropbox: () => fakeDropbox({ token: "tok" }), onedrive: () => fakeOneDrive({ token: "tok" }), "google-drive": () => fakeDrive({ token: "tok" }), box: () => fakeBox({ token: "tok" }), webdav: () => fakeWebDav({ user: "me", pass: "pw", ...dav }), pcloud: () => fakePCloud({ tokens: ["tok"] }) };
    const fake = fakes[provider]();
    globalThis.fetch = fake.fetchFn as typeof fetch;
    const root = provider === "box" ? (fake as ReturnType<typeof fakeBox>).add("PixelRoll", "0") : provider === "google-drive" ? "ourfolder0001" : provider === "pcloud" ? "0" : "PixelRoll";
    const ref = `isc_${String(credentials.size + 1).padStart(32, "0")}`;
    credentials.set(`${ORG}:${ref}`, provider === "webdav" ? { kind: "basic", provider, url: "https://dav.test/dav", username: "me", password: "pw" } : { kind: "oauth", provider, accessToken: "tok", expiresIn: 3600, facts: { access: "app", apiHost: "api.pcloud.com" } });
    const id = `con_${"0123456789ABCDEFGHJKMNPQRS".slice(0, 25)}${"BDGWXP"[["dropbox", "onedrive", "google-drive", "box", "webdav", "pcloud"].indexOf(provider)]}`;
    await control.prepare("INSERT INTO storage_connection (id, tenant_id, provider, integration_ref, label, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, 0)").bind(id, tenantId, provider, ref, provider, root).run();
    return { id, fake, fetchFn: fake.fetchFn };
  };

  const call = (path: string, method = "GET", body?: unknown, actor = "usr_owner", org = ORG): Promise<Response> => {
    const req = new Request(`https://x/v1/organizations/${org}${path}`, {
      method,
      headers: { "x-actor-subject-id": actor, "x-actor-subject-type": "user", "x-actor-email": `${actor}@Example.com` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return path.startsWith("/photos") ? photos(req, env as never) : hub(req, env as never);
  };
  const internal = (path: string, init: RequestInit = {}): Promise<Response> => hub(new Request(`https://h${path}`, { ...init, headers: { "x-internal-actor": "photos-worker", ...(init.headers as Record<string, string>) } }), env as never);
  await call("/photos/tenants", "POST");
  const control = env.DB_CONTROL as D1Database;
  const tenantId = (await control.prepare("SELECT id FROM photos_tenant").first<{ id: string }>())!.id;

  let made = 0;
  const connect = async (over: Record<string, unknown> = {}, actor = "usr_owner", org = ORG): Promise<StorageConnection> => {
    const n = ++made;
    const res = await call("/storage/connections", "POST", { provider: "s3-compatible", label: `Bucket ${n}`, rootPath: `c${n}`, credentials: { endpoint: `https://s${n}.test`, bucket: "photos", accessKeyId: "AKIAGOOD", secretAccessKey: "secret-secret" }, ...over }, actor, org);
    if (res.status !== 201) throw new Error(`connect answered ${res.status}: ${await res.text()}`);
    return data<StorageConnection>(res);
  };
  const events = async (): Promise<{ type: string; actor_id: string; payload: string; org_id: string }[]> =>
    (await (env.PLATFORM_DB as D1Database).prepare("SELECT type, actor_id, payload, org_id FROM events_event_log ORDER BY rowid").all<{ type: string; actor_id: string; payload: string; org_id: string }>()).results;
  const connection = async (id: string): Promise<StorageConnection> => data(await call(`/storage/connections/${id}`));
  return { env, s3, credentials, call, internal, connect, connectTo, connection, control, tenantId, mail, events, revoked, refuse, governors, indexers, queue, transfers: queue, keepers, uploads, ledgers, sessions };
}

export async function data<T>(r: Response): Promise<T> {
  return ((await r.json()) as { data: T }).data;
}
export async function errorCode(r: Response): Promise<[number, string]> {
  return [r.status, ((await r.json()) as { error: { code: string } }).error.code];
}
