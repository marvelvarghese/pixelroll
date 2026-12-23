import { route as gateway } from "@immich-gateway-worker/router";
import { route as photos } from "@photos-worker/router";
import { ORG } from "./hub-world";
import { jpegWithExif } from "./exif.test";
import { photosWorld } from "./photos-world";

// Virtual Immich servers with real workers behind them (photos-world.ts), and
// people whose ids look like identity's, as the gateway turns them into UUIDs.

const person = (n: number) => `usr_${String(n).padStart(32, "0")}`;
export const OWNER = person(1);
export const ADMIN = person(2);
export const ANN = person(3);
export const BEN = person(4);
/** Belongs to no workspace here. */
export const STRANGER = person(9);
export const emailOf = (user: string) => `p${user.slice(-1)}@example.com`;
export const uuidOf = (user: string) => user.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

export type Reply<T = Record<string, unknown>> = { status: number; body: T; res: Response };
export async function read<T = Record<string, unknown>>(p: Promise<Response>): Promise<Reply<T>> {
  const res = await p;
  const text = await res.clone().text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: a file, or nothing.
  }
  return { status: res.status, body: body as T, res };
}

export async function immichWorld() {
  const w = await photosWorld();
  const roles = new Map([[OWNER, "owner"], [ADMIN, "admin"], [ANN, "builder"], [BEN, "viewer"]]);
  const state = { membershipDown: false };
  const before = w.env.MEMBERSHIP_WORKER as { fetch(u: string, i?: RequestInit): Promise<Response> };
  w.env.MEMBERSHIP_WORKER = {
    fetch: async (u: string, init?: RequestInit) => {
      if (state.membershipDown) return new Response("down", { status: 500 });
      const { subject, orgId } = JSON.parse(String(init?.body)) as { subject: { id: string }; orgId: string };
      const role = roles.get(subject.id);
      return role ? Response.json({ data: { memberships: [{ kind: "role_assignment", role, scope: { kind: "organization", orgId } }] } }) : before.fetch(u, init);
    },
  };
  const after: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void after.push(p) } as unknown as ExecutionContext;
  const env = {
    ...w.env, IMMICH_LINKS_KEY: "5e".repeat(32), PUBLIC_GATEWAY_URL: "https://gw.test", CONSOLE_URL: "https://console.test",
    PHOTOS_WORKER: { fetch: (u: string, init?: RequestInit) => photos(new Request(u, init), w.env as never, ctx) },
  } as Record<string, unknown>;

  /** The platform API, as api-edge calls it. */
  const platform = <T = never>(user: string, path: string, method = "GET", body?: unknown, org = ORG) =>
    read<{ data: T; error?: { code: string } }>(
      gateway(
        new Request(`https://immich-gateway.internal/v1/organizations/${org}/immich-servers${path}`, {
          method, headers: { "x-actor-subject-id": user, "x-actor-subject-type": "user", "x-actor-email": emailOf(user), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        env as never,
      ),
    );
  /** The Immich API of a server, as the app calls it. */
  const app = <T = Record<string, unknown>>(slug: string, token: string | null, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const form = init.body instanceof FormData;
    return read<T>(
      gateway(
        new Request(`https://gw.test/s/${slug}/api${path}`, {
          method: init.method ?? "GET",
          headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body !== undefined && !form ? { "content-type": "application/json" } : {}), ...init.headers },
          ...(init.body === undefined ? {} : { body: form ? (init.body as FormData) : JSON.stringify(init.body) }),
        }),
        env as never,
      ),
    );
  };
  const createServer = async (slug: string, over: Record<string, unknown> = {}, by = OWNER) => {
    const r = await platform<{ id: string; libraryIds: string[] }>(by, "", "POST", { name: slug, slug, ...over });
    if (r.status !== 201) throw new Error(`create ${slug}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data;
  };
  const passwordFor = async (user: string, serverId: string) => {
    const r = await platform<{ password: string }>(user, `/${serverId}/app-passwords`, "POST", {});
    if (r.status !== 201) throw new Error(`password: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data.password;
  };
  /** Signs a person in to a server with a new app password; answers the session's token. */
  const signIn = async (user: string, server: { id: string }, slug: string) => {
    const r = await app<{ accessToken: string }>(slug, null, "/auth/login", { method: "POST", body: { email: emailOf(user), password: await passwordFor(user, server.id) } });
    if (r.status !== 201) throw new Error(`login: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.accessToken;
  };
  let shot = 0;
  /** A photo nobody has uploaded before. */
  const photo = () => {
    const n = ++shot;
    const jpeg = jpegWithExif({ make: "Google", dto: `2023:05:01 10:${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}` });
    const out = new Uint8Array(jpeg.length + 4);
    out.set(jpeg);
    new DataView(out.buffer).setUint32(jpeg.length, n);
    return out;
  };
  /** Backs a photo up as the app does; answers its Immich id. */
  const backUp = async (slug: string, token: string, fields: Record<string, string> = {}, file: Uint8Array = photo()) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ deviceAssetId: `IMG_${shot}`, deviceId: "pixel-9", fileCreatedAt: "2023-05-01T10:00:00.000Z", fileModifiedAt: "2023-05-01T10:00:00.000Z", ...fields })) f.set(k, v);
    f.set("assetData", new File([file as never], fields.filename ?? `IMG_${shot}.jpg`, { type: "image/jpeg" }));
    const r = await app<{ id: string }>(slug, token, "/assets", { method: "POST", body: f });
    if (r.status !== 201 && r.status !== 200) throw new Error(`upload: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.id;
  };
  /** The native API, as this person. */
  const native = <T>(user: string, path: string, init: RequestInit = {}) => w.json<T>(path, { ...init, actor: user });
  /** This person's own library. */
  const libraryOf = async (user: string) => (await native<{ libraries: { id: string; role: string }[] }>(user, "/tenants/current")).libraries.find((l) => l.role === "owner")!.id;
  /** Lets someone into another's library. */
  const letIn = async (owner: string, user: string, role: "editor" | "viewer") => native(owner, `/libraries/${await libraryOf(owner)}/members/${user}`, { method: "PUT", body: JSON.stringify({ role }) });
  // Each has been here before, so each has a library of their own.
  for (const user of [OWNER, ANN, BEN]) await native(user, "/tenants/current");
  return { ...w, env, roles, state, after, platform, app, createServer, passwordFor, signIn, photo, backUp, native, libraryOf, letIn };
}
export type ImmichWorld = Awaited<ReturnType<typeof immichWorld>>;
