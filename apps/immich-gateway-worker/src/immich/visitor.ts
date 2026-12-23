import type { SharedAsset, SharedView } from "@saas/contracts/photos";
import { controlScope, sharedLinkByKey } from "@saas/photos-db";
import { requireUse, sha256Hex } from "./auth.js";
import { ImmichError } from "./http.js";
import { librariesOn, NativeError } from "./native.js";
import type { ServerRequest } from "./surface.js";

// Someone with a shared link, who is signed in to nothing (PXK-5). The native
// API's public routes check the link on every request (photos-worker's
// share-visit.ts); here it must also be this server's: of its workspace, made
// by someone who may still use the server, and showing only its libraries.

export interface VisitedLink {
  id: string;
  kind: "album" | "individual";
  albumId: string | null;
  showMetadata: boolean;
  createdAt: string;
  /** The address asked for in place of the key. */
  slug: string | null;
}

export interface Visitor {
  key: string;
  pass: string | null;
  /** Who made the link. */
  userId: string;
  link: VisitedLink;
  view: SharedView;
}

const invalid = () => new ImmichError(401, "Invalid share key");
export const PASS_COOKIE = "immich_shared_link_token";
const PASSES_RE = new RegExp(`(?:^|;\\s*)${PASS_COOKIE}=([^;]*)`);

// ── keys, kept encrypted ────────────────────────────────────────────────────

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function sealer(r: ServerRequest): Promise<CryptoKey | null> {
  const hex = r.env.IMMICH_LINKS_KEY ?? "";
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return crypto.subtle.importKey("raw", Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16)), "AES-GCM", false, ["encrypt", "decrypt"]);
}
/** A sealed key opens only as the key of the link it was sealed for. */
const bound = (r: ServerRequest, linkId: string) => enc.encode(`${r.ctx.tenantId}/${linkId}`);

export async function seal(r: ServerRequest, linkId: string, key: string): Promise<string | null> {
  const k = await sealer(r);
  if (!k) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bound(r, linkId) }, k, enc.encode(key));
  return `${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function unseal(r: ServerRequest, linkId: string, sealed: string | null): Promise<string | null> {
  const k = sealed && (await sealer(r));
  const [iv, ct] = (sealed ?? "").split(".");
  if (!k || !iv || !ct) return null;
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv), additionalData: bound(r, linkId) }, k, unb64(ct)));
  } catch {
    return null;
  }
}

// ── visits ──────────────────────────────────────────────────────────────────

const headersOf = async (r: ServerRequest, pass: string | null, given?: HeadersInit) => {
  const h = new Headers(given);
  h.set("x-photos-libraries", (await librariesOn(r)).join(","));
  h.set("x-request-id", `ims_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`);
  if (pass) h.set("x-share-pass", pass);
  return h;
};

export async function visitFetch(r: ServerRequest, v: { key: string; pass: string | null }, path: string, init: RequestInit = {}): Promise<Response> {
  if (!r.env.PHOTOS_WORKER) throw new NativeError(503, "photos_unavailable");
  return r.env.PHOTOS_WORKER.fetch(`https://photos.internal/v1/public/photos/shares/${v.key}${path}`, { ...init, headers: await headersOf(r, v.pass, init.headers) });
}

/** A visit's refusal as Immich would put it. */
export async function visitFailure(res: Response): Promise<Error> {
  const e = ((await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null)?.error;
  if (e?.code === "share_password_required") return new ImmichError(401, "Password required");
  if (e?.code === "share_password_wrong") return new ImmichError(401, "Invalid password");
  if (e?.code === "share_expired" || (e?.code === "not_found" && res.status === 404)) return invalid();
  if (e?.code === "share_forbidden") return new ImmichError(403, e.message ?? "Forbidden");
  if (e?.code === "asset_not_found") return new ImmichError(400, "Not found or no asset.view access");
  if (e?.code === "rate_limited") return new ImmichError(429, e.message ?? "Try again later", { "retry-after": res.headers.get("retry-after") ?? "60" });
  return new NativeError(res.status, e?.code ?? "upstream_error", e?.message);
}

/** The passes this browser has for links with a password: `<link id>.<pass>`, with commas between. */
export function passesOf(request: Request): string[] {
  const m = PASSES_RE.exec(request.headers.get("cookie") ?? "");
  return (m?.[1] ?? "").split(",").filter((p) => /^shl_[0-9A-Z]{26}\.[\w.-]{1,100}$/.test(p)).slice(-20);
}

/** The key or address in the request, if it names a link. */
function named(r: ServerRequest): { key?: string; slug?: string } | null {
  const q = r.url.searchParams;
  const key = r.request.headers.get("x-immich-share-key") || q.get("key");
  if (key) return { key };
  const slug = r.request.headers.get("x-immich-share-slug") || q.get("slug");
  return slug ? { slug } : null;
}

export type Door = Omit<Visitor, "view">;

/** The link a request names, before its password; null when it names none. */
export async function doorOf(r: ServerRequest, by = named(r)): Promise<Door | null> {
  if (!by) return null;
  const c = controlScope(r.env, r.ctx);
  let key = by.key ?? null;
  if (by.slug) {
    const row = await c.first<{ link_id: string; sealed_key: string | null }>("immich_shared_link", { server_id: r.server.id, slug: by.slug });
    key = row && (await unseal(r, row.link_id, row.sealed_key));
  }
  const link = key && /^[A-Za-z0-9_-]{43}$/.test(key) ? await sharedLinkByKey(r.env, await sha256Hex(key)) : null;
  if (!key || !link || link.tenant_id !== r.ctx.tenantId) throw invalid();
  await requireUse(r.env, r.ctx, r.server.id, link.owner_id, "Invalid share key");
  return {
    key, userId: link.owner_id, pass: passesOf(r.request).find((p) => p.startsWith(`${link.id}.`))?.slice(link.id.length + 1) ?? null,
    link: { id: link.id, kind: link.kind, albumId: link.album_id, showMetadata: link.show_metadata === 1, createdAt: new Date(link.created_at).toISOString(), slug: by.slug ?? null },
  };
}

export async function enter(r: ServerRequest, d: Door): Promise<Visitor> {
  const res = await visitFetch(r, d, "");
  if (!res.ok) throw await visitFailure(res);
  return { ...d, view: ((await res.json()) as { data: SharedView }).data };
}

/** Whoever the request's link lets in; null when it names none. */
export async function visitorOf(r: ServerRequest): Promise<Visitor | null> {
  const d = await doorOf(r);
  return d && enter(r, d);
}

/** Opens a link that has a password; answers the cookie's new value. */
export async function unlock(r: ServerRequest, d: Door, password: string): Promise<{ pass: string; cookie: string }> {
  const res = await visitFetch(r, d, ":unlock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
  if (!res.ok) throw await visitFailure(res);
  const { pass } = ((await res.json()) as { data: { pass: string } }).data;
  const value = [...passesOf(r.request).filter((p) => !p.startsWith(`${d.link.id}.`)), `${d.link.id}.${pass}`].slice(-20).join(",");
  return { pass, cookie: value };
}

/** A page of what a link shows. */
export async function visitorPage(r: ServerRequest, v: Visitor, cursor: string | null): Promise<{ assets: SharedAsset[]; cursor: string | null }> {
  const res = await visitFetch(r, v, `/assets${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
  if (!res.ok) throw await visitFailure(res);
  const page = (await res.json()) as { data: SharedAsset[]; meta?: { cursor?: string | null } };
  return { assets: page.data, cursor: page.meta?.cursor ?? null };
}

export async function visitorAssets(r: ServerRequest, v: Visitor, most = 20_000): Promise<SharedAsset[]> {
  const out: SharedAsset[] = [];
  let cursor: string | null = null;
  do {
    const page = await visitorPage(r, v, cursor);
    out.push(...page.assets);
    cursor = page.cursor;
  } while (cursor && out.length < most);
  return out;
}
