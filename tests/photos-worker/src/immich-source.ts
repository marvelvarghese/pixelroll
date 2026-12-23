import { createHash } from "node:crypto";
import { handleAiCustody } from "@integrations-worker/ai-custody";
import type { PhotoImport } from "@saas/contracts/photos-imports";
import { d1 } from "./d1-sqlite";
import { importsWorld } from "./imports-world";

// An Immich server to import from, as far as an import sees one. What it answers
// was written down from a real Immich 4.0.1: which fields there are, that a key
// sees no locked photo, what a photo looks like in someone else's album.

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ME = uuid(1);
export const OTHER = uuid(2);
export const KEY = "immich-key-that-nobody-may-see";

export interface Theirs {
  n: number;
  name: string;
  body: Uint8Array;
  owner?: string;
  visibility?: "timeline" | "archive" | "hidden" | "locked";
  favourite?: boolean;
  trashed?: boolean;
  /** `dateTimeOriginal`, `localDateTime` and the zone, as the server has them. */
  taken?: string;
  local?: string;
  zone?: string;
  place?: [number, number];
  description?: string;
  rating?: number;
  clip?: number;
}

export function immichServer() {
  const assets = new Map<string, Theirs>();
  const albums: { n: number; name: string; description?: string; owner?: string; of: number[] }[] = [];
  const tags: { n: number; value: string; of: number[] }[] = [];
  const people: { n: number; name: string; hidden?: boolean; of: number[] }[] = [];
  const state = { version: [4, 0, 1], permissions: ["all"] as string[], key: KEY, down: false };
  /** Every call: its method and path, and whether a redirect would have been followed. */
  const calls: { method: string; path: string; redirect: string | undefined; range: string | null }[] = [];
  /** Answers in its place, when a test says so. */
  const hook: { answer?: (path: string, init: RequestInit | undefined) => Response | undefined | Promise<Response | undefined> } = {};
  /** What a photo is said to be, changed on its way out. */
  const edit: { asset?: (a: Record<string, unknown>) => unknown } = {};
  const add = (...a: Theirs[]) => a.forEach((x) => assets.set(uuid(x.n), x));
  const wire = (a: Theirs) => ({
    id: uuid(a.n), ownerId: a.owner ?? ME, type: /\.(mov|mp4)$/i.test(a.name) ? "VIDEO" : "IMAGE", originalPath: `/data/${a.name}`, originalFileName: a.name, originalMimeType: /\.mov$/i.test(a.name) ? "video/quicktime" : /\.mp4$/i.test(a.name) ? "video/mp4" : /\.jpg$/i.test(a.name) ? "image/jpeg" : "application/octet-stream",
    fileCreatedAt: a.taken ?? "2019-03-02T08:00:00.000Z", localDateTime: a.local ?? a.taken ?? "2019-03-02T08:00:00.000Z", isFavorite: a.favourite === true, isTrashed: a.trashed === true, isOffline: false, visibility: a.visibility ?? "timeline",
    checksum: createHash("sha1").update(a.body).digest("base64"), livePhotoVideoId: a.clip ? uuid(a.clip) : null, people: [],
    exifInfo: { fileSizeInByte: a.body.byteLength, dateTimeOriginal: (a.taken ?? "2019-03-02T08:00:00.000Z").replace(".000Z", "+00:00"), timeZone: a.zone ?? null, latitude: a.place?.[0] ?? null, longitude: a.place?.[1] ?? null, description: a.description ?? "", rating: a.rating ?? null },
  });
  const no = (status: number, message: string) => Response.json({ message, statusCode: status }, { status });

  const fetchFn = async (u: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(u);
    const h = new Headers(init?.headers);
    const path = url.pathname.replace(/^\/api/, "");
    calls.push({ method: init?.method ?? "GET", path, redirect: init?.redirect, range: h.get("range") });
    if (state.down) throw new TypeError("fetch failed");
    const other = await hook.answer?.(path, init);
    if (other) return other;
    if (path === "/server/version") return Response.json({ major: state.version[0], minor: state.version[1], patch: state.version[2] });
    // It quotes the key, as a careless server would.
    if (h.get("x-api-key") !== state.key) return no(401, `Invalid API key ${h.get("x-api-key")}`);
    if (path === "/api-keys/me") return Response.json({ id: uuid(9), name: "k", permissions: state.permissions });
    const may = (p: string) => state.permissions.includes("all") || state.permissions.includes(p);
    if (path === "/users/me") return may("user.read") ? Response.json({ id: ME, name: "Ann", email: "ann@example.com" }) : no(403, "Missing required permission: user.read");
    if (path === "/assets/statistics") return may("asset.statistics") ? Response.json({ images: assets.size, videos: 0, total: assets.size }) : no(403, "Missing required permission: asset.statistics");
    if (path === "/tags") return may("tag.read") ? Response.json(tags.map((t) => ({ id: uuid(t.n), name: t.value.split("/").pop(), value: t.value }))) : no(403, "Missing required permission: tag.read");
    if (path === "/people") return may("person.read") ? Response.json({ people: people.map((p) => ({ id: uuid(p.n), name: p.name, isHidden: p.hidden === true })), hasNextPage: false }) : no(403, "Missing required permission: person.read");
    if (path === "/albums") return Response.json(albums.map((a) => ({ id: uuid(a.n), albumName: a.name, description: a.description ?? "", assetCount: a.of.length, shared: Boolean(a.owner), albumUsers: [{ user: { id: a.owner ?? ME }, role: "owner" }] })));
    if (path === "/search/metadata" && init?.method === "POST") {
      const q = JSON.parse(String(init.body)) as { albumIds?: string[]; tagIds?: string[]; personIds?: string[]; page: number; size: number };
      const of = [...(q.albumIds ? albums : []), ...(q.tagIds ? tags : []), ...(q.personIds ? people : [])].find((s) => [q.albumIds, q.tagIds, q.personIds].some((ids) => ids?.includes(uuid(s.n))))?.of;
      const all = [...assets.values()].filter((a) => !a.trashed && a.visibility !== "locked" && a.visibility !== "hidden" && (of ? of.includes(a.n) : (a.owner ?? ME) === ME));
      const items = all.slice((q.page - 1) * q.size, q.page * q.size).map(wire).map((x) => (edit.asset ? edit.asset(x) : x));
      return Response.json({ albums: { items: [] }, assets: { items, count: items.length, total: items.length, nextPage: all.length > q.page * q.size ? String(q.page + 1) : null, nextCursor: null } });
    }
    const one = /^\/assets\/([0-9a-f-]{36})(\/original)?$/.exec(path);
    const a = one && assets.get(one[1]!);
    if (!a || a.visibility === "locked") return no(404, "Not Found");
    if (!one![2]) return Response.json(wire(a));
    const r = /^bytes=(\d+)-(\d*)$/.exec(h.get("range") ?? "");
    const part = r ? a.body.slice(Number(r[1]), r[2] ? Number(r[2]) + 1 : undefined) : a.body;
    return new Response(part as BodyInit, { status: r ? 206 : 200, headers: { "content-length": String(part.byteLength), "content-type": wire(a).originalMimeType } });
  };
  return { assets, albums, tags, people, state, calls, hook, edit, add, fetchFn };
}

export async function immichWorld() {
  const w = await importsWorld();
  const server = immichServer();
  const platform = d1({ version: 1, migrations: [240, 280].map((n) => ({ id: String(n), context: "integrations", path: n === 240 ? "240_integrations_ai_grants/up.sql" : "280_integrations_import_grants/up.sql", checksum: "", description: "" })) } as never);
  const storage = w.env.INTEGRATIONS_WORKER as Fetcher;
  /** What custody was asked to do, without what it was given. */
  const asked: string[] = [];
  w.env.INTEGRATIONS_WORKER = {
    fetch: async (u: string, init?: RequestInit) => {
      const path = new URL(u).pathname;
      const own = await handleAiCustody(path, new Request(u, init), { ENVIRONMENT: "t", PLATFORM_DB: platform, STORAGE_CREDENTIALS_KEY: "ab".repeat(32) } as never, "r");
      if (own) asked.push(path.split("/").slice(3).filter((p) => !p.startsWith("iim_")).join("/"));
      return own ?? storage.fetch(u, init);
    },
  };
  const buckets = globalThis.fetch;
  /** Requests to the server since the last were counted too, for the tests that cut an import off. */
  globalThis.fetch = (async (u: string, init?: RequestInit) => {
    if (new URL(u).host !== "immich.test") return buckets(u, init);
    await w.hook.before?.("immich.test", init?.method ?? "GET", new URL(u).pathname);
    const res = await server.fetchFn(u, init);
    w.hook.after?.();
    return res;
  }) as typeof fetch;

  const start = (over: Record<string, unknown> = {}, actor?: string) => w.photos(`/libraries/${w.libraryId}/imports`, { method: "POST", body: JSON.stringify({ kind: "immich", url: "https://immich.test", apiKey: KEY, ...over }), ...(actor ? { actor } : {}) });
  /** Imports it all, thumbnails too. */
  const imported = async (over: Record<string, unknown> = {}): Promise<PhotoImport> => {
    const res = await start(over);
    if (res.status !== 201) throw new Error(`import: ${res.status} ${await res.text()}`);
    const { id } = ((await res.json()) as { data: PhotoImport }).data;
    const errors = [...(await w.work()), ...(await w.run())];
    if (errors.length) throw errors[0]!;
    return w.look(id);
  };
  const resume = (id: string, apiKey?: string) => w.photos(`/imports/${id}:resume`, { method: "POST", body: JSON.stringify(apiKey ? { apiKey } : {}) });
  const grants = async () => (await platform.prepare("SELECT status, envelope FROM integrations_import_grants ORDER BY rowid").all<{ status: string; envelope: string }>()).results;
  return { ...w, server, start, imported, resume, grants, asked, platform };
}
export type ImmichWorld = Awaited<ReturnType<typeof immichWorld>>;
