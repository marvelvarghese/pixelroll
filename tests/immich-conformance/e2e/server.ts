import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { hashPassword } from "@immich-gateway-worker/immich/auth";
import { giveLibrary } from "@immich-gateway-worker/server-access";
import { route as gateway } from "@immich-gateway-worker/router";
import { controlScope, contextForTenant, newId } from "@saas/photos-db";
import { route as photos } from "@photos-worker/router";
import { ORG } from "../../photos-worker/src/hub-world";
import { photosWorld } from "../../photos-worker/src/photos-world";

// A virtual Immich server on this machine for Immich's own e2e API suite: the
// real gateway, photos-worker and storage-hub-worker, on SQLite and a bucket in
// memory. It listens where the suite looks for Immich.
//
// What Immich does and a virtual server leaves to PixelRoll is done here in its
// place, and nothing else is: people sign up and leave (PixelRoll's workspace),
// and the suite's own SQL (shims/pg.mjs).

const PORT = Number(process.env.PORT ?? 2285);
const SLUG = "e2e";
const uuidOf = (user: string) => user.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const userOf = (uuid: string) => `usr_${uuid.replace(/-/g, "")}`;

interface Person { id: string; email: string; name: string; admin: boolean; createdAt: string }
type World = Awaited<ReturnType<typeof make>>;

async function make() {
  const w = await photosWorld();
  const people = new Map<string, Person>();
  w.env.MEMBERSHIP_WORKER = {
    fetch: async (_u: string, init?: RequestInit) => {
      const { subject, orgId } = JSON.parse(String(init?.body)) as { subject: { id: string }; orgId: string };
      const role = subject.id === "usr_owner" ? "owner" : people.has(subject.id) ? "viewer" : null;
      return Response.json({ data: { memberships: role ? [{ kind: "role_assignment", role, scope: { kind: "organization", orgId } }] : [] } });
    },
  };
  await w.connect();
  const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
  const env = { ...w.env, IMMICH_LINKS_KEY: "5e".repeat(32), PUBLIC_GATEWAY_URL: `http://127.0.0.1:${PORT}`, PHOTOS_WORKER: { fetch: (u: string, init?: RequestInit) => photos(new Request(u, init), w.env as never, ctx) } };
  const made = await gateway(
    new Request(`https://immich-gateway.internal/v1/organizations/${ORG}/immich-servers`, { method: "POST", headers: { "x-actor-subject-id": "usr_owner", "x-actor-subject-type": "user" }, body: JSON.stringify({ name: "e2e", slug: SLUG }) }),
    env as never,
  );
  const serverId = ((await made.json()) as { data: { id: string } }).data.id;
  const tenant = (await contextForTenant(env as never, w.tenantId, "e2e"))!;
  return { ...w, env, people, serverId, tenant, c: controlScope(env as never, tenant) };
}

let world: World;
let pipeline: Promise<unknown> = Promise.resolve();
const events: { event: string; data: unknown; to: string }[] = [];

/** A person of the workspace who may sign in here with this password. */
async function join(b: { email: string; password: string; name?: string; isAdmin?: boolean }, admin: boolean): Promise<Person> {
  const { c, serverId, tenant, env } = world;
  const now = Date.now();
  const id = `usr_${crypto.randomUUID().replace(/-/g, "")}`;
  const email = b.email.toLowerCase();
  const person: Person = { id, email, name: b.name ?? email, admin, createdAt: new Date(now).toISOString() };
  world.people.set(id, person);
  await c.insert("immich_server_member", { server_id: serverId, user_id: id, role: admin ? "admin" : "user" });
  await c.insert("immich_user", { server_id: serverId, user_id: id, email, name: person.name, created_at: now });
  await giveLibrary(env as never, tenant, c, serverId, id);
  await c.insert("immich_app_password", { id: newId("iap", now), server_id: serverId, user_id: id, email, label: "e2e", password_hash: await hashPassword(b.password), created_at: now });
  return person;
}

const adminWire = (p: Person, deletedAt: string | null = null) => ({
  id: uuidOf(p.id), email: p.email, name: p.name, isAdmin: p.admin, avatarColor: "primary", profileImagePath: "", profileChangedAt: p.createdAt, createdAt: p.createdAt, updatedAt: p.createdAt, deletedAt, oauthId: "",
  shouldChangePassword: false, status: deletedAt ? "deleted" : "active", storageLabel: null, quotaSizeInBytes: null, quotaUsageInBytes: 0, license: null, clusterGroupId: uuidOf(p.id),
});

/** What PixelRoll does for a virtual server, asked for in Immich's words. */
async function elsewhere(method: string, path: string, body: () => Promise<Record<string, never>>): Promise<Response | null> {
  if (method === "POST" && path === "/auth/admin-sign-up") return Response.json(adminWire(await join(await body(), true)), { status: 201 });
  if (method === "POST" && path === "/admin/users") return Response.json(adminWire(await join(await body(), false)), { status: 201 });
  if (method === "POST" && path === "/system-metadata/admin-onboarding") return new Response(null, { status: 204 });
  // People come with the AI epic. The asset tests make one before anything else; here they get one that nothing shows.
  const one = /^\/admin\/users\/([0-9a-f-]{36})$/.exec(path);
  if (one && method === "DELETE") {
    const p = world.people.get(userOf(one[1]!));
    if (!p) return null;
    world.people.delete(p.id);
    return Response.json(adminWire(p, new Date().toISOString()));
  }
  return null;
}

/** The tables the suite empties, as ours. */
const TABLES: Record<string, string[]> = { api_key: ["immich_api_key"], session: ["immich_session_device", "immich_session"], person: [], person_group: [] };
/** Those that are in the index. */
const INDEX_TABLES: Record<string, string[]> = { tag: ["photos_asset_tag", "photos_tag"] };
let boxes = 0;
/** A face someone's model found, as the suite writes it. */
async function face(assetUuid: string, personUuid: string): Promise<Response> {
  const { fromImmichId } = await import("@saas/contracts/immich-ids");
  const { aiPeople } = await import("@saas/photos-db");
  const [asset, person] = [fromImmichId(assetUuid, "ast"), fromImmichId(personUuid, "per")];
  const people = aiPeople(world.env as never, world.tenant);
  const p = person && (await people.person(person));
  if (!asset || !p) return Response.json({ message: "no such person" }, { status: 400 });
  const id = newId("fac");
  const x = boxes++ * 10;
  const env = world.env as unknown as Record<string, D1Database>;
  await env[`DB_IDX_${String(world.tenant.shardId).padStart(2, "0")}`]!.prepare("INSERT INTO photos_face (id, tenant_id, library_id, asset_id, model_id, image_width, image_height, x1, y1, x2, y2, score, embedding, placed, created_at) VALUES (?, ?, ?, ?, 'test', 100000, 100, ?, 0, ?, 10, 0.9, '', 1, 1)").bind(id, world.tenant.tenantId, p.library_id, asset, x, x + 10).run();
  await people.assign(p.library_id, [id], p.id, Date.now());
  return Response.json({ ok: true });
}

async function sql(text: string, params: string[] = []): Promise<Response> {
  if (text.startsWith("INSERT INTO asset_face ")) return face(params[0]!, params[1]!);
  if (text.startsWith('UPDATE "person" ')) return Response.json({ ok: true });
  const tables = [...(/TRUNCATE (.+?) CASCADE/.exec(text)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]!);
  if (tables.length === 0) return Response.json({ message: "unknown SQL" }, { status: 400 });
  if (tables.includes("user")) {
    await pipeline;
    world = await make();
    events.length = 0;
    heard = {};
    return Response.json({ ok: true });
  }
  if (tables.some((t) => !TABLES[t] && !INDEX_TABLES[t])) return Response.json({ message: "unknown table" }, { status: 400 });
  for (const t of tables.flatMap((x) => INDEX_TABLES[x] ?? [])) for (const db of ["DB_IDX_00", "DB_IDX_01", "DB_IDX_02", "DB_IDX_03"]) await (world.env as unknown as Record<string, D1Database>)[db]!.prepare(`DELETE FROM ${t}`).run();
  for (const t of tables.flatMap((x) => TABLES[x] ?? [])) await world.c.delete(t as "immich_api_key", { server_id: world.serverId });
  return Response.json({ ok: true });
}

/** Runs what uploads started, one at a time, as Workflows does soon after. */
function settle(): Promise<unknown> {
  const w = world;
  pipeline = pipeline.then(async () => {
    if (w.queue.length === 0) return;
    const { toImmichId } = await import("@saas/contracts/immich-ids");
    // One that comes while others are run is run too, and is told of like them.
    for (const e of await w.run((id) => events.push({ event: "on_upload_success", data: { id: toImmichId(id) }, to: "*" }))) console.error("pipeline:", e.message);
  });
  return pipeline;
}

/** What the change feed says happened to photos since last asked, as Immich's own events. */
let heard: Record<string, number> = {};
async function listen(): Promise<void> {
  const { toImmichId } = await import("@saas/contracts/immich-ids");
  const env = world.env as unknown as Record<string, D1Database>;
  for (const db of ["DB_IDX_00", "DB_IDX_01", "DB_IDX_02", "DB_IDX_03"]) {
    const rows = await env[db]!.prepare("SELECT c.seq, c.entity_id AS id, c.op, a.visibility FROM photos_change c LEFT JOIN photos_asset a ON a.id = c.entity_id WHERE c.entity = 'asset' AND c.seq > ? ORDER BY c.seq").bind(heard[db] ?? 0).all<{ seq: number; id: string; op: string; visibility: string | null }>();
    for (const x of rows.results) {
      heard[db] = x.seq;
      const id = toImmichId(x.id);
      if (x.op === "delete") events.push({ event: "on_asset_delete", data: id, to: "*" });
      else if (x.visibility === "hidden") events.push({ event: "on_asset_hidden", data: id, to: "*" });
      else events.push({ event: "on_asset_update", data: { id }, to: "*" });
    }
  }
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/__test/sql") {
    const q = (await request.json()) as { sql: string; params?: string[] };
    return sql(q.sql, q.params);
  }
  if (url.pathname === "/__test/events") {
    await settle();
    await listen();
    const since = url.searchParams.get("since");
    const from = since === "now" ? events.length : Number(since);
    return Response.json({ events: events.slice(from), cursor: events.length });
  }
  // The server's own address, as its pages name it.
  if (url.pathname.startsWith(`/s/${SLUG}/`)) url.pathname = url.pathname.slice(SLUG.length + 3);
  const page = /^\/(share|s)\//.test(url.pathname);
  if (!page && !url.pathname.startsWith("/api/")) return new Response("not found", { status: 404 });
  const path = page ? "" : url.pathname.slice(4);
  const done = await elsewhere(request.method, path, () => request.clone().json() as Promise<Record<string, never>>);
  if (done) return done;
  url.pathname = `/s/${SLUG}${url.pathname}`;
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  // The suite's link has the password "foo". PixelRoll takes 4 characters or more, so here it is one longer.
  const longer = path.startsWith("/shared-links") && hasBody ? (await request.clone().text()).replace('"password":"foo"', '"password":"foo4"') : null;
  const res = await gateway(new Request(url, { method: request.method, headers: request.headers, ...(hasBody ? { body: longer ?? (await request.arrayBuffer()) } : {}) }), world.env as never);
  if (request.method === "POST" && path === "/assets") void settle();
  return res;
}

async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
  const hasBody = req.method !== "GET" && req.method !== "HEAD" && chunks.length > 0;
  let out: Response;
  try {
    out = await handle(new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url}`, { method: req.method!, headers, ...(hasBody ? { body: Buffer.concat(chunks) } : {}) }));
  } catch (err) {
    console.error(req.method, req.url, err);
    out = Response.json({ message: "Internal server error" }, { status: 500 });
  }
  if (out.status >= 500) console.error(out.status, req.method, req.url);
  res.statusCode = out.status;
  for (const [k, v] of out.headers) if (k !== "set-cookie") res.setHeader(k, v);
  const cookies = out.headers.getSetCookie();
  if (cookies.length) res.setHeader("set-cookie", cookies.map((c) => c.replace(/Path=[^;]+/, "Path=/").replace("; Secure", "")));
  if (out.body) Readable.fromWeb(out.body as never).pipe(res);
  else res.end();
}

world = await make();
createServer((req, res) => void answer(req, res)).listen(PORT, "127.0.0.1", () => console.log(`ready on ${PORT}`));
