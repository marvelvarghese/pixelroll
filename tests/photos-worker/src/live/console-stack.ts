import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { StorageConnection } from "@saas/contracts/photos";
import edge from "../../../../apps/api-edge/src/index";
import { route as immich } from "@immich-gateway-worker/router";
import { route as custody } from "@integrations-worker/router";
import { route as membership } from "../../../../apps/membership-worker/src/router";
import { route as policy } from "../../../../apps/policy-worker/src/router";
import { ImportWorkflow } from "@photos-worker/imports/engine";
import { fakeDrive } from "../../../storage-adapters/src/fakes/drive";
import { orgUuid, ORG, pass } from "../hub-world";
import { google, googlePhotos } from "../google-picker";
import { immichServer } from "../immich-source";
import { placementWorld, type Bucket } from "../placement-world";
import { side, zipOf } from "../takeout-zip";
import { agentWorld } from "../agent-world";
import { fakeS3 } from "../../../storage-adapters/src/fakes/s3";

// The whole API for the console, on one port of this machine: the real edge,
// photos, Immich, storage, membership, policy and credential Workers on SQLite,
// with storage providers in memory. What is made up: who a token belongs to, the
// providers, and Google's consent page. `tests/web-console-next/browser` runs
// it; the pictures are drawn here, so there are no real people's photos in it.
//
//   PORT=8790 SCENE=demo|empty|large [PHOTOS=50000] [S3_URL=http://127.0.0.1:9000] node dist/console-stack.mjs

const PORT = Number(process.env.PORT ?? 8790);
const CONSOLE = process.env.CONSOLE_URL ?? "http://localhost:3001";
const SCENE = process.env.SCENE ?? "demo";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

interface Pixels {
  metadata(): Promise<{ width?: number; height?: number; format?: string }>;
  rotate(): Pixels;
  resize(o: { width?: number; height?: number; fit?: string; withoutEnlargement?: boolean }): Pixels;
  webp(o: { quality: number }): Pixels;
  jpeg(o: { quality: number }): Pixels;
  withExif(e: Record<string, Record<string, string>>): Pixels;
  toBuffer(): Promise<Buffer>;
}
// The one wrangler's local Images binding uses.
const viaWrangler = createRequire(createRequire(resolve(ROOT, "apps/web-console-next/package.json")).resolve("wrangler/package.json"));
const sharp = createRequire(viaWrangler.resolve("miniflare"))("sharp") as (b: Buffer) => Pixels;

const PEOPLE = [
  { id: "usr_owner", email: "asha@example.com", name: "Asha Menon", role: "owner" },
  { id: "usr_admin", email: "tomas@example.com", name: "Tomás Rey", role: "admin" },
  { id: "usr_viewer", email: "lin@example.com", name: "Lin Wei", role: "viewer" },
];

/** Past the storage in memory, to a real server. */
const outside = globalThis.fetch;
const w = await placementWorld();
const env = w.env;
const platform = env.PLATFORM_DB as D1Database;
// Off unless asked for, as on stage and prod.
if (process.env.ENCRYPTED_LIBRARIES) env.ENCRYPTED_LIBRARIES = process.env.ENCRYPTED_LIBRARIES;
for (const p of PEOPLE) {
  await platform.batch([
    platform.prepare("INSERT INTO identity_users (id, email, email_lower, display_name) VALUES (?, ?, ?, ?)").bind(p.id, p.email, p.email, p.name),
    platform.prepare("INSERT INTO membership_organization_members (id, org_id, subject_id) VALUES (?, ?, ?)").bind(crypto.randomUUID(), orgUuid(ORG), p.id),
    platform.prepare("INSERT INTO membership_role_assignments (id, org_id, subject_id, role) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), orgUuid(ORG), p.id, p.role),
  ]);
}
await platform.prepare("INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, 'Menon family', 'home', 'home')").bind(orgUuid(ORG)).run();

const worker = (route: (r: Request, e: never) => Promise<Response>, e: Record<string, unknown>) => ({
    // Node wants to be told that a stream is sent; Workers do not.
    fetch: (u: RequestInfo, i?: RequestInit) => route(new Request(u, { ...i, ...(i?.body ? { duplex: "half" } : {}) } as RequestInit), e as never).catch((err: unknown) => (console.error(u, err), Promise.reject(err))),
  }) as unknown as Fetcher;
const POLICY_WORKER = worker(policy, { ENVIRONMENT: "local" });
const SOLO_MODE = process.env.SOLO_MODE ?? "true";
/** The Free plan: six people. */
const BILLING_WORKER = { fetch: async () => Response.json({ data: { orgId: ORG, entitlementKey: "limit.members", allowed: true, reason: "enabled", enabled: true, valueType: "quantity", limitValue: 6 }, meta: { requestId: "r", cursor: null } }) } as unknown as Fetcher;
env.MEMBERSHIP_WORKER = worker(membership, { ENVIRONMENT: "local", PLATFORM_DB: platform, POLICY_WORKER, BILLING_WORKER, SOLO_MODE,
  PHOTOS_WORKER: { fetch: (u: string, i?: RequestInit) => photosRoute(new Request(u, i), env as never, waiting) } as unknown as Fetcher,
});
/**
 * With S3_URL (http://127.0.0.1:9000), a connection to https://minio.test is one to
 * that server: custody takes https only, and a phone sends to it directly.
 */
const S3_URL = process.env.S3_URL;
/** The same, by an address as Cloudflare gives one: the app's page for R2 takes no other. */
const R2 = `https://${"0".repeat(31)}1.r2.cloudflarestorage.com`;
const local = async (r: Request, e: never) => {
  const res = await custody(r, e);
  return S3_URL ? new Response((await res.text()).replaceAll("https://minio.test", S3_URL).replaceAll(R2, S3_URL), res) : res;
};
env.INTEGRATIONS_WORKER = worker(local, {
  ENVIRONMENT: "local", PLATFORM_DB: platform, STORAGE_CREDENTIALS_KEY: "a".repeat(64), PUBLIC_API_URL: `http://localhost:${PORT}`, CONSOLE_URL: CONSOLE,
  GOOGLE_DRIVE_CLIENT_ID: "local", GOOGLE_DRIVE_CLIENT_SECRET: "local", GOOGLE_PHOTOS_CLIENT_ID: "local", GOOGLE_PHOTOS_CLIENT_SECRET: "local",
});
/** Imports go on by themselves, with short waits. */
env.IMPORTS = {
  create: async (o: { id: string; params: unknown }) => {
    const step = { do: async (_n: string, a: unknown, b?: unknown) => structuredClone(await ((typeof a === "function" ? a : b) as () => Promise<unknown>)()), sleep: (_n: string, ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 300))) };
    setTimeout(() => void new ImportWorkflow({} as never, env as never).run({ payload: o.params, timestamp: new Date(), instanceId: o.id } as never, step as never).catch((e: unknown) => console.error("import", e)), 50);
  },
  get: async () => Promise.reject(new Error("no such instance")),
};

// ── providers ──────────────────────────────────────────────────────────────

const drive = fakeDrive({ token: "ya29", limit: 15_000_000_000 });
const toBuckets = globalThis.fetch;
const slow = { ms: 0 };
const theirs = googlePhotos();
const oldServer = immichServer();
globalThis.fetch = (async (u: string, i?: RequestInit) => {
  const url = new URL(String(u));
  if (slow.ms) await new Promise((r) => setTimeout(r, slow.ms));
  if (S3_URL && url.origin === S3_URL) return outside(String(u), { ...i, ...(i?.body ? { duplex: "half" } : {}) } as RequestInit);
  if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "ya29", refresh_token: "1//x", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/photospicker.mediaitems.readonly openid email", id_token: `x.${Buffer.from(JSON.stringify({ email: "asha@example.com" })).toString("base64url")}.x` });
  if (url.host === "immich.test") return oldServer.fetchFn(String(u), i);
  const photos = await google(theirs, String(u), i);
  if (photos) return photos;
  if (url.host.endsWith("googleapis.com")) {
    if (i?.method === "POST" && url.pathname === "/drive/v3/files") {
      const meta = JSON.parse(String(i.body)) as { name: string; mimeType: string };
      return Response.json({ id: drive.add(meta).id });
    }
    return drive.fetchFn(String(u), i);
  }
  // Whoever types a server's name under .test into a form finds an empty bucket there.
  if (url.host.endsWith(".test") && !w.buckets.has(url.host) && !url.host.startsWith("nowhere")) w.buckets.set(url.host, fakeS3({ bucket: "photos", accessKeyId: "AKIAGOOD" }) as Bucket);
  return toBuckets(String(u), i);
}) as typeof fetch;

// ── pictures ───────────────────────────────────────────────────────────────

const read = async (s: ReadableStream) => Buffer.from(await new Response(s).arrayBuffer());
env.IMAGES = {
  info: async (s: ReadableStream) => {
    const m = await sharp(await read(s)).metadata();
    return { format: `image/${m.format}`, fileSize: 1, width: m.width, height: m.height };
  },
  input: (stream: ReadableStream) => {
    let size = 250;
    const t = {
      transform: (x: ImageTransform) => ((size = x.width ?? size), t),
      output: async (o: { quality?: number }) => {
        const out = await sharp(await read(stream)).rotate().resize({ width: size, height: size, fit: "inside", withoutEnlargement: true }).webp({ quality: o.quality ?? 75 }).toBuffer();
        return { response: () => new Response(new Uint8Array(out)) };
      },
    };
    return t;
  },
};

let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const between = (a: number, b: number) => a + (b - a) * random();

/** A landscape nobody has been to. */
function landscape(width: number, height: number): string {
  const hue = Math.floor(between(0, 360));
  const hills = Array.from({ length: 4 }, (_, i) => {
    const base = height * (0.45 + i * 0.13);
    const points = Array.from({ length: 9 }, (_x, k) => `${(k * width) / 8},${Math.round(base - between(0, height * (0.2 - i * 0.03)))}`);
    return `<polygon points="0,${height} ${points.join(" ")} ${width},${height}" fill="hsl(${(hue + 150 + i * 12) % 360} ${30 + i * 8}% ${58 - i * 13}%)"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 60% 45%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 80% 82%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#s)"/><circle cx="${between(0.15, 0.85) * width}" cy="${between(0.12, 0.35) * height}" r="${between(0.04, 0.09) * width}" fill="hsl(${(hue + 60) % 360} 95% 90%)"/>${hills.join("")}</svg>`;
}

const CAMERAS = [["Fujifilm", "X-T5"], ["Apple", "iPhone 17 Pro"], ["SONY", "ILCE-7M4"]] as const;
const PLACES: [number, number][] = [[27.7172, 85.324], [38.7223, -9.1393], [9.9312, 76.2673], [35.6762, 139.6503]];
const dms = (v: number) => {
  const a = Math.abs(v);
  const [d, m] = [Math.floor(a), Math.floor((a % 1) * 60)];
  return `${d}/1 ${m}/1 ${Math.round((((a % 1) * 60) % 1) * 6000)}/100`;
};

async function picture(at: Date, i: number): Promise<Buffer> {
  const [width, height] = i % 5 === 3 ? [900, 1200] : i % 7 === 4 ? [1600, 700] : [1200, 800];
  const [make, model] = CAMERAS[i % 3]!;
  const place = i % 2 ? PLACES[Math.floor(i / 6) % PLACES.length] : undefined;
  const when = at.toISOString().slice(0, 19).replace(/-/g, ":").replace("T", " ");
  return sharp(Buffer.from(landscape(width, height)))
    .jpeg({ quality: 80 })
    .withExif({
      IFD0: { Make: make, Model: model },
      IFD2: { DateTimeOriginal: when, FNumber: "28/10", ExposureTime: "1/250", ISOSpeedRatings: "200", FocalLength: "35/1" },
      ...(place ? { IFD3: { GPSLatitudeRef: place[0] < 0 ? "S" : "N", GPSLatitude: dms(place[0]), GPSLongitudeRef: place[1] < 0 ? "W" : "E", GPSLongitude: dms(place[1]) } } : {}),
    })
    .toBuffer();
}

const DAY = 86_400_000;
async function addPhoto(i: number, at: Date, headers: Record<string, string> = {}, actor?: string): Promise<string> {
  const words = ["Ridge", "Harbour", "Morning", "Valley", "Lake", "Coast", "Trail", "Dusk"];
  return w.add(new Uint8Array(await picture(at, i)), "image/jpeg", { "x-pixelroll-filename": encodeURIComponent(`${words[i % 8]} ${1000 + i}.jpg`), "x-pixelroll-taken-at": at.toISOString(), ...headers }, actor);
}

/** Two seconds of moving colour in a format this browser plays. */
function movie(): Uint8Array {
  return new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "gradients=s=640x360:d=2:r=24", "-c:v", "libvpx-vp9", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "-"], { maxBuffer: 50_000_000 }));
}
env.MEDIA = { input: () => ({ transform: () => ({ output: () => ({ response: async () => new Response(new Uint8Array(await picture(new Date(), 1))) }) }) }) };

// ── scenes ─────────────────────────────────────────────────────────────────

const connections: Record<string, StorageConnection> = {};
// Buckets made with Object Lock, by name.
for (const name of (process.env.LOCKS ?? "").split(",").filter(Boolean)) w.locks.add(name);
const ids: string[] = [];

async function demo(photos: number): Promise<void> {
  connections.r2 = await w.bucket("r2", "primary", { label: "Family R2" });
  connections.b2 = await w.bucket("b2", "backup", { label: "Backblaze" });
  connections.nas = await w.bucket("nas", "spare", { label: "NAS in the hall", capBytes: 40_000_000 });
  const today = Date.now();
  for (let i = 0; i < photos; i++) ids.push(await addPhoto(i, new Date(today - i * (i < 20 ? 0.4 : 9) * DAY - between(0, 0.3) * DAY)));
  // This day, some years ago.
  for (let y = 1; y <= 2; y++) for (let k = 0; k < 3; k++) ids.push(await addPhoto(200 + y * 10 + k, new Date(new Date().setFullYear(new Date().getFullYear() - y) - k * 600_000)));
  ids.push(await w.add(movie(), "video/mp4", { "x-pixelroll-filename": "Waves.mp4", "x-pixelroll-taken-at": new Date(today - 3 * DAY).toISOString() }));
  await w.run();
  await w.settle();
}

/** Photos that are somewhere else yet, for the import pages: on the storage, in a Takeout there, on another server and in Google Photos. */
async function elsewhere(): Promise<void> {
  const at = (n: number) => new Date(Date.UTC(2016, n % 12, 1 + (n % 27), 10));
  const drawn = async (n: number) => new Uint8Array(await picture(at(n), n));
  const put = (name: string, body: Uint8Array) => void w.buckets.get("r2.test")!.objects.set(`pix/${name}`, { body, etag: name, meta: {}, at: at(1).getTime() });
  for (let n = 300; n < 306; n++) put(`Old camera/${n < 303 ? "Lofoten" : "Garden"}/DSC0${n}.jpg`, await drawn(n));
  put("Old camera/Garden/notes.txt", new Uint8Array(20));
  put("Old camera/Garden/broken.jpg", new Uint8Array());
  const year = "Takeout/Google Photos/Photos from 2016";
  put("Google/takeout-001.zip", zipOf([{ name: `${year}/Pier.jpg`, body: await drawn(310) }, { name: `${year}/Pier.jpg.supplemental-metadata.json`, body: side({ title: "Pier.jpg", description: "Before the storm" }, at(310).getTime()) }, { name: "Takeout/Google Photos/By the sea/metadata.json", body: JSON.stringify({ title: "By the sea" }) }, { name: "Takeout/Google Photos/By the sea/Gulls.jpg", body: await drawn(311) }]));
  put("Google/takeout-002.zip", new Uint8Array(5000));
  for (let n = 320; n < 324; n++) oldServer.add({ n, name: `Immich ${n}.jpg`, body: await drawn(n), favourite: n === 320, taken: at(n).toISOString() });
  oldServer.albums.push({ n: 330, name: "From the old server", of: [320, 321] });
  theirs.items.push({ id: "g1", name: "Chosen.jpg", body: await drawn(340), created: at(340).toISOString() });
}

/** So many photos as rows, one drawn thumbnail for every 40th of them. */
const samples: Uint8Array[] = [];
async function large(count: number): Promise<void> {
  connections.r2 = await w.bucket("r2", "primary", { label: "Family R2" });
  const first = await addPhoto(0, new Date());
  await w.run();
  for (let i = 0; i < 40; i++) samples.push(new Uint8Array(await sharp(Buffer.from(landscape(i % 5 === 3 ? 188 : 250, i % 5 === 3 ? 250 : 167))).webp({ quality: 70 }).toBuffer()));
  const db = env.DB_IDX_00 as D1Database;
  const same = "tenant_id, library_id, owner_id, kind, mime, size_bytes, original_name, taken_at, replica_state, pipeline_state, created_at, updated_at";
  await db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO photos_asset (id, checksum_sha1, ${same}) SELECT 'ast_' || printf('%026d', i), printf('%040x', i), ${same} FROM n, photos_asset WHERE id = ?`).bind(count - 1, first).run();
  // Spread over fifteen years, with busy months and quiet ones.
  await db.prepare("UPDATE photos_asset SET taken_at = ? - CAST(substr(id, -6) AS INTEGER) * ? - (abs(random()) % 86400000), width = CASE WHEN CAST(substr(id, -6) AS INTEGER) % 5 = 3 THEN 800 ELSE 1200 END, height = CASE WHEN CAST(substr(id, -6) AS INTEGER) % 5 = 3 THEN 1200 ELSE 800 END WHERE id != ?").bind(Date.now(), Math.floor((15 * 365 * DAY) / count), first).run();
  await db.batch([
    db.prepare("DELETE FROM photos_bucket_count"),
    db.prepare("INSERT INTO photos_bucket_count (tenant_id, library_id, bucket, n) SELECT tenant_id, library_id, strftime('%Y-%m', taken_at / 1000, 'unixepoch') AS month, count(*) FROM photos_asset GROUP BY library_id, month"),
  ]);
  ids.push(first);
}

/** Computers at home, each with a folder in memory. Their agents answer pings by themselves, as sockets do. */
const homes = await agentWorld(w);
type Home = Awaited<ReturnType<typeof homes.atHome>>;
const machines = new Map<string, Home>();
const agentHere = async (name: string, hello = {}) => {
  const home = await homes.atHome(name, hello);
  machines.set(name, home);
  return home;
};

if (SCENE === "demo") {
  await demo(Number(process.env.PHOTOS ?? 60));
  await elsewhere();
}
if (SCENE === "large") await large(Number(process.env.PHOTOS ?? 50_000));

// ── what a test can do to it ───────────────────────────────────────────────

const acts: Record<string, (b: Record<string, string>) => unknown> = {
  /** The service behind a connection stops, or starts, answering. */
  down: (b) => void (w.buckets.get(`${b.name}.test`)!.down = b.down !== "false"),
  /** Its copies of the first `count` photos are gone, or spoilt, and a check has not found it yet. */
  harm: async (b) => {
    const objects = w.buckets.get(`${b.name}.test`)!.objects;
    const rows = await w.rows<{ path: string }>("SELECT path FROM photos_replica WHERE connection_id = ? AND asset_id IS NOT NULL AND state = 'ok' ORDER BY asset_id LIMIT ?", connections[b.name!]!.id, Number(b.count ?? 1));
    for (const r of rows) {
      if (b.how === "spoil") objects.set(r.path, { ...objects.get(r.path)!, body: new Uint8Array([1, 2, 3]), etag: "spoilt" });
      else objects.delete(r.path);
    }
    return rows.length;
  },
  /** What moves copies stops (`transfers`), or all that works by itself (`all`), so that what is under way can be looked at. */
  hold: (b) => void (held = b.what === "all" || b.what === "transfers" ? b.what : null),
  /** Computers at home: one is paired (`code`, or without asking anybody), comes or leaves. */
  agent: async (b) => {
    const known = machines.get(b.name!);
    if (b.what === "leave") return void (await known!.end.leaves());
    if (b.what === "come") return void (known!.end = await known!.comes());
    if (b.code) return (await homes.redeem(b.code)).status;
    return (await agentHere(b.name!, { ml: b.ml === "true", transcode: b.transcode === "true" })).agentId;
  },
  /** Time goes by at once. */
  pass: (b) => pass(Number(b.ms)),
  /** In Google Photos somebody has chosen. */
  chose: () => void (theirs.chosen = true),
  /** The other Immich server takes no key any more, or this one. */
  immichKey: (b) => void (oldServer.state.key = b.key!),
  slow: (b) => void (slow.ms = Number(b.ms)),
  state: async () => ({ connections, ids, libraryId: w.libraryId, orgId: ORG, drive: drive.files.size, proofs }),
};
/** When anybody asked whether photos are safe. */
const proofs: number[] = [];
let held: "all" | "transfers" | null = null;

// ── serving ────────────────────────────────────────────────────────────────

const waiting = { waitUntil: () => undefined } as unknown as ExecutionContext;
const { route: photosRoute } = await import("@photos-worker/router");
const { route: hubRoute } = await import("@storage-hub-worker/router");
/**
 * Signing in, as the identity worker answers it, with one made-up thing: a
 * person's token is their id, and any code will do. Somebody new gets an
 * account and a workspace of their own, as they do live.
 */
interface Row { id: string; email: string; display_name: string | null; last_org_slug: string | null }
const HEX_RE = /^usr_(.{8})(.{4})(.{4})(.{4})(.{12})$/;
/** As it is kept: the made-up people by their token, new ones by their UUID. */
const kept = (token: string) => (token.length === 36 ? token.replace(HEX_RE, "$1-$2-$3-$4-$5") : token);
/** Sessions that were signed out: they open nothing more. */
const ended = new Set<string>();
/** Phones that are signed in, the same two for everybody: the one that asks, and one to end. */
const phones = [["dev_1", "This Pixel", 0], ["dev_2", "Old phone", 9 * 86_400_000]] as const;
const phonesEnded = new Set<string>();
const personOf = async (session: string) => {
  if (ended.has(session)) return null;
  // Each window has a session of its own, as devices do: the limits count by it.
  const token = session.split(".")[0]!;
  const row = await platform.prepare("SELECT * FROM identity_users WHERE id = ?").bind(kept(token)).first<Row>();
  return row && { ...row, stored: row.id, id: token };
};
const answer = (data: unknown, status = 200) => Response.json({ data, meta: { requestId: "r", cursor: null } }, { status });
const identity = {
  fetch: async (u: string, i?: RequestInit) => {
    const path = new URL(u).pathname;
    const body = i?.body ? ((await new Response(i.body as never).json()) as Record<string, string>) : {};
    if (path.endsWith("/login/start")) return answer({ challengeId: `chl_${Buffer.from(body.email!.toLowerCase()).toString("hex")}`, expiresAt: new Date(Date.now() + 600_000).toISOString(), delivery: { mode: "local_debug", emailHint: body.email, code: "123456" } });
    if (path.endsWith("/login/complete")) {
      const email = Buffer.from(body.challengeId!.slice(4), "hex").toString();
      const known = await platform.prepare("SELECT * FROM identity_users WHERE email_lower = ?").bind(email).first<Row>();
      const theirs = known && (/^usr_/.test(known.id) ? known.id : `usr_${known.id.replace(/-/g, "")}`);
      // A new session, though it goes by the name of one that was signed out.
      if (theirs) ended.delete(theirs);
      phonesEnded.clear();
      let row = theirs && (await personOf(theirs));
      if (!row) {
        const id = `usr_${crypto.randomUUID().replace(/-/g, "")}`;
        await platform.prepare("INSERT INTO identity_users (id, email, email_lower) VALUES (?, ?, ?)").bind(kept(id), email, email).run();
        await (env.MEMBERSHIP_WORKER as Fetcher).fetch("https://membership.internal/v1/organizations", { method: "POST", headers: { "content-type": "application/json", "x-actor-subject-id": id, "x-actor-subject-type": "user", "x-actor-email": email }, body: JSON.stringify({ name: email.split("@")[0], slug: `personal-${id.replace("_", "-")}` }) });
        row = (await personOf(id))!;
      }
      return answer({ token: row.id, tokenType: "bearer", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), user: { id: row.id, email: row.email, displayName: row.display_name } });
    }
    if (path.includes("/oauth/")) return answer({ providers: [] });
    const p = await personOf((new Headers(i?.headers).get("authorization") ?? "").replace("Bearer ", ""));
    if (!p) return Response.json({ error: { code: "unauthenticated", message: "Sign in again" } }, { status: 401 });
    if (path.endsWith("/logout") && i?.method === "POST") {
      ended.add((new Headers(i.headers).get("authorization") ?? "").replace("Bearer ", ""));
      return answer({ success: true });
    }
    const phone = /\/devices\/(\w+)$/.exec(path)?.[1];
    if (phone && i?.method === "DELETE") {
      if (phonesEnded.has(phone) || !phones.some(([id]) => id === phone)) return Response.json({ error: { code: "not_found", message: "There is no such device" } }, { status: 404 });
      phonesEnded.add(phone);
      return answer({ id: phone, ended: true });
    }
    if (path.endsWith("/devices")) return answer(phones.filter(([id]) => !phonesEnded.has(id)).map(([id, name, ago]) => ({ id, name, kind: "android", current: id === "dev_1", createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString(), lastUsedAt: new Date(Date.now() - ago).toISOString() })));
    if (path.endsWith("/account/deletion") && i?.method === "GET") return answer({ email: p.email, workspaces: [], undoDays: 0, storage: null, encryptedLibraries: 0 });
    if (path.endsWith("/profile") && i?.method === "PATCH") {
      if (body.displayName !== undefined) await platform.prepare("UPDATE identity_users SET display_name = ? WHERE id = ?").bind((p.display_name = body.displayName), p.stored).run();
      if (body.lastOrgSlug !== undefined) await platform.prepare("UPDATE identity_users SET last_org_slug = ? WHERE id = ?").bind((p.last_org_slug = body.lastOrgSlug), p.stored).run();
    }
    const user = { id: p.id, email: p.email, displayName: p.display_name, lastOrgSlug: p.last_org_slug };
    return answer(path.endsWith("/profile") ? { user } : { actor: { actorType: "user", actorId: p.id, email: p.email }, user });
  },
} as unknown as Fetcher;
/** Immich servers are at `/s/<slug>` of this port: the app's side, and the pages of its links. */
const immichEnv = {
  ...env, ENVIRONMENT: "local", PUBLIC_GATEWAY_URL: `http://localhost:${PORT}`, CONSOLE_URL: CONSOLE, IMMICH_LINKS_KEY: "b".repeat(64),
  PHOTOS_WORKER: worker((r, e) => photosRoute(r, e, waiting), env),
};
const edgeEnv = {
  ENVIRONMENT: "local", SOLO_MODE, IDENTITY_WORKER: identity, MEMBERSHIP_WORKER: env.MEMBERSHIP_WORKER, INTEGRATIONS_WORKER: env.INTEGRATIONS_WORKER,
  PHOTOS_WORKER: worker((r, e) => photosRoute(r, e, waiting), env), STORAGE_HUB_WORKER: worker(hubRoute, env), IMMICH_GATEWAY_WORKER: worker(immich, immichEnv),
};
const THUMB = /\/photos\/assets\/ast_(\d{26})\/(?:thumbnail|preview)$/;

createServer((req, res) => {
  void (async () => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = `http://localhost:${PORT}${req.url}`;
    const path = new URL(url).pathname;
    const act = /^\/__test\/(\w+)$/.exec(path);
    if (act) {
      const out = await acts[act[1]!]!(Object.fromEntries(new URL(url).searchParams));
      res.end(JSON.stringify(out ?? null));
      return;
    }
    if (path.endsWith("/photos/assets:prove")) proofs.push(Date.now());
    const sample = samples.length && req.method === "GET" ? THUMB.exec(path) : null;
    let out: Response;
    if (sample) {
      const n = Number(sample[1]);
      out = new Response(samples[(n % 5 === 3 ? 3 : 0) + (n % 5 === 3 ? (n % 8) * 5 : n % 40 % 5 === 3 ? 1 : n % 40)]! as never, { headers: { "content-type": "image/webp", "access-control-allow-origin": req.headers.origin ?? "*", "access-control-allow-credentials": "true" } });
    } else {
      const init: RequestInit & { duplex?: string } = { method: req.method!, headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : [])) };
      if (chunks.length && req.method !== "GET") init.body = Buffer.concat(chunks) as never;
      const request = new Request(url, init);
      out = /^\/(?:s|share)\//.test(path) ? await immich(request, immichEnv as never) : await edge.fetch(request as never, edgeEnv as never);
    }
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (out.body) for await (const c of out.body as unknown as AsyncIterable<Uint8Array>) if (!res.write(c)) await new Promise((r) => res.once("drain", r));
    res.end();
  })().catch((err: unknown) => {
    console.error(req.method, req.url, err);
    res.writeHead(500).end();
  });
}).listen(PORT, () => console.warn(`ready: ${SCENE} on ${PORT}`));

// Time passes here as it does outside: alarms ring, and new photos get their thumbnails.
for (;;) {
  await new Promise((r) => setTimeout(r, 100));
  for (const m of machines.values()) if (m.end.socket.readyState === 1) m.end.pings();
  await w.run();
  const until = performance.now() + 200;
  for (let rang = 1; rang > 0 && performance.now() < until; await new Promise((r) => setImmediate(r))) {
    rang = 0;
    for (const all of held === "all" ? [] : [w.keepers, ...(held ? [] : [w.transfers]), w.indexers, w.governors]) rang += await all.ring().catch((e: unknown) => (console.error("alarm", e), 0));
  }
}
